import {
  execFileSync,
  execSync,
  type StdioOptions,
  spawn,
  spawnSync,
} from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  fchmodSync,
  constants as fsConstants,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createConnection, isIP } from 'node:net';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from 'node:path';
import { UNTITLED_CHAT_TITLE } from '@kontourai/station-contracts/conversation-title';
import {
  MANAGED_POLICY_INVALID_MARKER,
  type ManagedPolicyUpdatesLimit,
  managedRemoteClientsDenial,
  managedUpdatesRefusal,
} from '@kontourai/station-contracts/managed-policy';
import {
  canonicalTenantAuthority,
  type HostedTenantRegistry,
  parseHostedTenantRegistry,
} from '@kontourai/station-contracts/tenancy';
import {
  MEDIA_UPLOAD_POLICIES,
  mediaUploadPolicy,
} from '@kontourai/station-contracts/walkthrough';
import {
  activeLocalApiBase,
  PUBLISH_ACTIVE_LOCAL_ENV,
  publishActiveLocalStation,
  removeOwnedActiveLocalStation,
} from '@kontourai/station-shared/active-local-station';
import { rmDirSyncRetrying } from '@kontourai/station-shared/fs-windows-compat';
import { readGitHeadSha, resolveGitInfo } from '@kontourai/station-shared/git';
import {
  configureHttpKeepAlive,
  configureHttpReceive,
} from '@kontourai/station-shared/http-upload';
import {
  claimInstanceEntry,
  findRunning as findRunningHomeInstances,
  readInstanceRegistry,
  reconcileStaleInstance,
  removeOwnedInstance,
  resolveInstanceRegistryPath,
  stationRunningOn,
} from '@kontourai/station-shared/instance-registry';
import {
  acquireFileMutationLock,
  appendLifecycleEvent,
  type StopIntent,
} from '@kontourai/station-shared/lifecycle-events';
import {
  OWNED_DEPENDENCY_INSTALL_SCRIPT,
  ownedDependencyInstallerUnavailable,
} from '@kontourai/station-shared/owned-dependency-installer';
import { pageReloads } from '@kontourai/station-shared/page-reload';
import { STATION_RELEASE_RINGS } from '@kontourai/station-shared/ports';
import {
  installerInheritedEnv,
  packagedInstallerCommand,
} from '@kontourai/station-shared/prebuilt-archive';
import {
  lookupProcessBirthFingerprint,
  resolveWindowsBirthHelper,
} from '@kontourai/station-shared/process-identity';
import {
  agreedToEarlierLiteWording,
  liteTelemetryNoticeText,
  liteTelemetryTerminalLines,
} from '@kontourai/station-shared/product-telemetry';
import { spawnedStationRoot } from '@kontourai/station-shared/runtime-path-resolver';
import {
  readServiceLauncherContext,
  SERVICE_LAUNCHER_ENV,
  serviceUpdatePaths,
} from '@kontourai/station-shared/service-launcher-protocol';
import {
  type StoreIntegrityReport,
  type StoreIntegrityResult,
  stationHomeStorePaths,
  storeIntegrityExitCode,
  verifySqliteStore,
} from '@kontourai/station-shared/sqlite-store-integrity';
import {
  createStationHomeBackup,
  restoreStationHomeBackup,
  type StationHomeBackupResult,
  type StationHomeRestoreResult,
} from '@kontourai/station-shared/station-home-archive';
import {
  admitRemoval,
  askWhoseDataFolder,
  createPrivateDirectorySync,
  driveKeepsRights,
  refuseDriveWithoutRights,
} from '@kontourai/station-shared/station-home-folder';
import {
  type KeptHomeData,
  listKeptHomeData,
} from '@kontourai/station-shared/station-home-kept-data';
import { acquireStationHomeMaintenanceLease } from '@kontourai/station-shared/station-home-lifecycle';
import { inspectStationHomeRecovery } from '@kontourai/station-shared/station-home-recovery-preflight';
import {
  ensureStationHomeSchemaSync,
  stationHomeSchemaNeedsReset,
} from '@kontourai/station-shared/station-home-schema';
import { describeBytes } from '@kontourai/station-shared/station-home-update-copy';
import {
  describeStationHomeUpdateRecovery,
  describeStationHomeUpdateState,
  readStationHomeUpdateHold,
} from '@kontourai/station-shared/station-home-update-hold';
import {
  UI_IMMUTABLE_ASSET_PATTERN,
  uiDocumentContentSecurityPolicy,
} from '@kontourai/station-shared/ui-document-policy';
import {
  createWindowsCommandGuardResolver,
  createWindowsOwnedWorkerLauncher,
} from '@kontourai/station-shared/windows-command-guard';
import {
  assertWindowsPrivateDirectory,
  openWindowsPrivateFile,
  verifyWindowsPrivateTree,
} from '@kontourai/station-shared/windows-file-security';
import {
  buildWindowsPrivateFileReadCommand,
  hardenWindowsPathsTrusted,
  WINDOWS_TRUST_COMMAND_TIMEOUT_MS,
  windowsSystemUtilityPath,
} from '@kontourai/station-shared/windows-path-trust';
import { homeIsLocked } from '@kontourai/station-supervisor/home-lock';
import {
  type StartProgressMessage,
  type StartStep,
  supervisorRunDir,
  WORKLOAD_HOST_BUNDLE_NAME,
} from '@kontourai/station-supervisor/protocol';
import {
  crashesAtEveryStart,
  readStartRecord,
  START_FAILED_ADVICE,
  type StartRecord,
  startRecordPath,
  TELL_AFTER_FAILED_STARTS,
} from '@kontourai/station-supervisor/start-record';
import { isLoopbackHost, planWatchChildren } from './dev-watch.js';
import { watchEntryFile } from './entry-file-watch.js';
import {
  CWD,
  DEFAULT_INSTANCE_ID,
  DEFAULT_PROJECT_HOME,
  DEFAULT_SERVER_PORT,
  DEFAULT_UI_PORT,
  getInstanceStatePath,
  LIFECYCLE_CODE_ROOT,
  type LifecycleHomeSource,
  normalizeHomePath,
  normalizeInstanceName,
  resolveLifecycleHomeTarget,
  resolveLifecycleInstanceId,
  resolveLifecycleState,
} from './helpers.js';
import {
  INSTALL_ROOT_MARKER_CONTENT,
  INSTALL_ROOT_MARKER_FILENAME,
  isPackagedReleaseChannel,
  type LifecycleCodeRoot,
  PACKAGED_RELEASE_MANIFEST_FILENAME,
  type PackagedReleaseChannel,
  type PackagedRuntimeChannel,
  packagedReleaseVersion,
  validatePackagedReleaseManifest,
} from './lifecycle-code-root.js';
import { isLoopbackSelfAuthEndpoint } from './local-self-auth.js';
import {
  assertManagedInheritedStationHost,
  installedRemoteClientsLimit,
} from './managed-remote-clients.js';
import {
  installedManagedUpdates,
  managedInstallerEnv,
} from './managed-update-installer.js';
import { cliHostTransport } from './pinned-local-host.js';
import {
  captureStableProcessFingerprint,
  createAppShortcut,
  createPathLink,
  fingerprintMatchesRecorded,
  inspectProcessFingerprint,
  killProcessTree,
  type ProcessFingerprint,
  promptYN,
  sleepSync,
} from './platform.js';
import {
  getProfileCredentialStore,
  isCliHostCredentialRef,
  readCliHostCredential,
} from './profile-credentials.js';
import { readProfileStore } from './profile-store.js';
import {
  type ProjectOutsideHome,
  projectsOutsideHome,
} from './projects-outside-home.js';
import { refuseStrandsRuntimeEnvironment } from './retired-features-option.js';
import { describeHomeInUse, freeStationPorts } from './second-station.js';
import type { CommandRunner } from './service.js';
import {
  renderServiceStatusCommand,
  resolveInstalledServiceRemedy,
} from './service-remedy.js';
import { inspectServiceSchedulingPolicy } from './service-scheduling.js';
import {
  findSupervisingServices,
  IGNORE_SERVICE_STATE_FLAG,
  renderSupervisingServiceRefusal,
} from './service-upgrade-guard.js';
import {
  DIRECT_LAUNCH_ENV,
  planServerLaunch,
  readAdmittedGeneration,
  requestSupervisorSync,
  runSupervisorHandoff,
  SUPERVISOR_BUNDLE_FILENAME,
  type SupervisorRequestTarget,
} from './supervisor-launch.js';
import { terminalSafeText } from './terminal-safe.js';
import {
  UI_PROXY_BACKEND_NAVIGATION_PREFIXES,
  UI_PROXY_BACKEND_PREFIXES,
  UI_PROXY_EXCLUDED_PREFIXES,
} from './ui-proxy-prefixes.js';
import {
  assertWindowsPathsTrusted,
  runWindowsTrustCommand,
} from './windows-path-trust.js';
import { createWindowsReadinessReader } from './windows-readiness-reader.js';

// Moved to lifecycle-code-root.ts (#2675 B1); re-exported for existing importers.
export {
  isPrebuiltArchiveRoot,
  PREBUILT_ARCHIVE_MARKER_CONTENT,
  PREBUILT_ARCHIVE_MARKER_FILENAME,
  validatePackagedReleaseManifest,
} from './lifecycle-code-root.js';

import {
  type LoadedManagedPolicy,
  ManagedPolicyInvalidError,
} from '@kontourai/station-shared/managed-policy';
import { loadInstalledManagedPolicyChecked } from './app-config-schema.js';

const SERVER_ENTRY_FILENAME = 'command-station.js';

/** MIME map for the static UI server. */
export const UI_MIME_TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.map': 'application/json',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
};

export { UI_PROXY_BACKEND_NAVIGATION_PREFIXES, UI_PROXY_BACKEND_PREFIXES };

interface UiServerDeps {
  http: typeof import('node:http');
  crypto: typeof import('node:crypto');
  fs: typeof import('node:fs');
  path: typeof import('node:path');
  dir: string;
  mime: Record<string, string>;
  inject: string;
  /** Port of the sibling server process; the proxy forwards here. */
  upstreamPort: number;
  /** Bare backend prefixes to proxy instead of 404ing (see {@link UI_PROXY_BACKEND_PREFIXES}). */
  backendPrefixes: string[];
  backendExcludedPrefixes?: readonly string[];
  /** Backend-owned HTML paths that bypass the navigation SPA fallback. */
  backendNavigationPrefixes?: string[];
  /** How long to wait for Station, for a test that cannot take minutes. */
  waitLimits?: {
    idleMs: number;
    probeEveryMs: number;
    silenceMs: number;
    totalMs: number;
  };
  readinessFile?: string;
  /** What the supervisor writes about failed starts (`start-record.ts`). */
  startRecordFile?: string;
  /** The launcher's record, and the update in it that this version came with. */
  updateRecord?: { file: string; id?: string };
  /**
   * The boot identity the backend must answer with. `supervised`: the backend
   * runs under the process supervisor, whose handoffs may serve a rebuilt
   * bundle with another sha. Its instance id and boot id, which every
   * generation inherits from this start, are the identity then.
   */
  identity?: SupervisedBootIdentity;
  internalApiToken?: string;
  trustedTailscaleServeOrigin?: string;
  /** Plain validated projection: no parser or live registry crosses serialization. */
  hostedTenantAuthorities?: Record<string, string>;
}

/**
 * The UI document rules shared with the web service worker
 * (`@kontourai/station-shared/ui-document-policy`). Module imports do not
 * survive `toString` serialization, so the spawned listener receives them as
 * dependencies like everything else; the in-process wrapper supplies them.
 */
interface UiRequestHandlerDeps extends UiServerDeps {
  immutableAsset: RegExp;
  documentCsp: (scriptNonce?: string) => string;
  readPrivateReadiness?: () => Promise<string | null>;
}

/**
 * Request handler for the static UI server. Serves built assets, injects the
 * API base into index.html (only when an explicit override was configured —
 * see `buildUiServerScript`), reverse-proxies backend calls to the sibling
 * server process (HTTP + SSE, unbuffered), and applies a *navigation-only*
 * SPA fallback.
 *
 * For any request with no matching static file: (a) a non-GET/HEAD method is
 * always proxied (the UI server never originates a non-idempotent response);
 * (b) a GET/HEAD whose `Accept` header (default the wildcard "any content
 * type" media range when absent — matches curl's and `fetch()`'s real
 * defaults) does not prefer `text/html` is a
 * same-origin backend call (`fetch('/api/...')`, an SSE `EventSource`, etc.)
 * — proxied only if it matches the backend-prefix allowlist, otherwise a
 * genuinely missing asset (e.g. a stale `.png`) 404s without an upstream
 * round-trip; (c) otherwise (`Accept` prefers `text/html`, i.e. a real
 * browser navigation/hard-refresh/deep-link, including to `/`, `/agents`,
 * `/settings`, etc.) falls back to `index.html` — this is what lets a client
 * route collide with a same-named bare backend prefix (`/agents` is both)
 * without either one shadowing the other.
 *
 * Defined as a standalone function so the same logic powers both the spawned
 * `node -e` UI process (via `Function.prototype.toString` serialization) and
 * the unit test — no drift between the two.
 */
export function uiRequestHandler(deps: UiServerDeps) {
  const launchWindowsReadinessWorker = createWindowsOwnedWorkerLauncher({
    spawn,
    resolveGuard: createWindowsCommandGuardResolver({
      sourceDirectory: deps.dir,
      fallbackDirectory: import.meta.dirname,
      stagedGuard: resolveWindowsBirthHelper(),
    }),
    timeoutMs: WINDOWS_TRUST_COMMAND_TIMEOUT_MS,
  });
  const reader =
    process.platform === 'win32' && deps.readinessFile && deps.identity
      ? createWindowsReadinessReader({
          launch: (signal) =>
            launchWindowsReadinessWorker(
              windowsSystemUtilityPath('powershell'),
              buildWindowsPrivateFileReadCommand(deps.readinessFile!),
              signal,
            ),
          timeoutMs: WINDOWS_TRUST_COMMAND_TIMEOUT_MS,
        })
      : undefined;
  const handler = createUiRequestHandler(
    {
      immutableAsset: UI_IMMUTABLE_ASSET_PATTERN,
      documentCsp: uiDocumentContentSecurityPolicy,
      ...deps,
      readPrivateReadiness: reader?.read,
    },
    (method, path) => mediaUploadPolicy(method, path, MEDIA_UPLOAD_POLICIES),
  );
  return Object.assign(handler, {
    ready: reader?.read() ?? Promise.resolve(null),
    close: () => reader?.close(),
  });
}

function createUiRequestHandler(
  deps: UiRequestHandlerDeps,
  uploadPolicy: (
    method: string,
    path: string,
  ) => typeof MEDIA_UPLOAD_POLICIES.walkthrough | undefined,
) {
  const {
    http,
    crypto,
    fs,
    path,
    dir,
    mime,
    inject,
    upstreamPort,
    backendPrefixes,
    backendExcludedPrefixes = [],
    backendNavigationPrefixes = [],
    readinessFile,
    startRecordFile,
    updateRecord,
    identity,
    internalApiToken,
    trustedTailscaleServeOrigin,
    hostedTenantAuthorities,
    immutableAsset,
    documentCsp,
    waitLimits,
  } = deps;
  const canonicalRoot = fs.realpathSync(dir);
  const containedAsset = (rawUrl: string) => {
    const rawPath = rawUrl.split('?')[0].split('#')[0];
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawPath);
    } catch {
      return { rejected: true as const };
    }
    if (decoded.includes('\0') || decoded.includes('\\')) {
      return { rejected: true as const };
    }
    const segments = decoded.split('/');
    if (segments.some((segment) => segment === '.' || segment === '..')) {
      return { rejected: true as const };
    }
    const candidate = path.resolve(canonicalRoot, decoded.replace(/^\/+/, ''));
    const relation = path.relative(canonicalRoot, candidate);
    if (
      relation === '..' ||
      relation.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relation)
    ) {
      return { rejected: true as const };
    }
    if (fs.existsSync(candidate)) {
      const real = fs.realpathSync(candidate);
      const realRelation = path.relative(canonicalRoot, real);
      if (
        realRelation === '..' ||
        realRelation.startsWith(`..${path.sep}`) ||
        path.isAbsolute(realRelation)
      ) {
        return { rejected: true as const };
      }
      return { rejected: false as const, candidate: real };
    }
    return { rejected: false as const, candidate };
  };

  // Declared *inside* this function (not at module scope) so they are
  // carried along by `uiRequestHandler.toString()`'s serialization into the
  // spawned standalone `node -e` process (see `buildUiServerScript`) — a
  // module-scope `const` referenced by this closure would otherwise be
  // undefined there and crash the UI server on the first proxied request,
  // the same failure class as the `__name` bug this file already works
  // around (verified empirically: a module-scope declaration here does NOT
  // survive re-serialization the way a same-function local does).
  //
  // Hop-by-hop headers (RFC 7230 §6.1) that must not be forwarded verbatim
  // to the upstream — they describe *this* client-proxy hop, not the
  // proxy-upstream one, and forwarding `Connection`/`Transfer-Encoding` in
  // particular can desync framing between the two independent connections.
  const HOP_BY_HOP_HEADERS = [
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
  ];
  const INTERNAL_TOKEN_HEADER = 'x-station-internal-token';
  const INTERNAL_CALLER_HEADER = 'x-station-proxy-caller';
  const INTERNAL_INGRESS_IDENTITY_HEADER = 'x-station-ingress-identity';
  const INTERNAL_PROXY_PEER_HEADER = 'x-station-proxy-peer';
  // station#3752: the browser-visible Host, preserved across the rewrite
  // below. A URL this backend mints FOR THE BROWSER (the consent review URL)
  // must name the host the browser is talking to, or the cookie that
  // authorizes it — scoped by host, not origin — is never sent.
  const INTERNAL_PROXY_FORWARDED_HOST_HEADER = 'x-station-proxy-forwarded-host';
  // #2894: this proxy's own attestation that its client sent forwarding
  // headers. `tailscale-*` is stripped below, so the fact must travel here.
  const INTERNAL_PROXY_CLIENT_FORWARDED_HEADER =
    'x-station-proxy-client-forwarded';
  const CLIENT_FORWARDING_HEADERS = [
    'forwarded',
    'x-forwarded-for',
    'x-forwarded-host',
    'x-real-ip',
  ];
  const INTERNAL_TENANT_HEADER = 'x-station-internal-tenant';
  // #2589: the Station-agent relay's orchestration thread. The backend
  // already ignores it from a `remote` caller; stripped here too.
  const INTERNAL_ORCHESTRATION_THREAD_HEADER = 'x-station-orchestration-thread';
  const TAILSCALE_HEADERS_INFO_URL = 'https://tailscale.com/s/serve-headers';
  const isLoopbackAddress = (value: string | undefined) => {
    const normalized = (value ?? '').trim().toLowerCase();
    return (
      normalized === '::1' ||
      normalized === '0:0:0:0:0:0:0:1' ||
      normalized.startsWith('127.') ||
      normalized.startsWith('::ffff:127.')
    );
  };
  const canonicalHostedAuthority = (value: string) => {
    if (
      !value ||
      value !== value.trim() ||
      value.length > 320 ||
      /[/?#@[\]\\,\s*]/.test(value) ||
      value.includes('://')
    )
      return undefined;
    const colon = value.indexOf(':');
    if (colon !== value.lastIndexOf(':')) return undefined;
    const host = (colon < 0 ? value : value.slice(0, colon)).toLowerCase();
    const port = colon < 0 ? undefined : value.slice(colon + 1);
    const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
    if (
      !host ||
      host.length > 253 ||
      host.endsWith('.') ||
      /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) ||
      !host.split('.').every((part) => label.test(part))
    )
      return undefined;
    if (
      port !== undefined &&
      !/^(?:[1-9]\d{0,3}|[1-5]\d{4}|6[0-4]\d{3}|65[0-4]\d{2}|655[0-2]\d|6553[0-5])$/.test(
        port,
      )
    )
      return undefined;
    return port === undefined ? host : `${host}:${port}`;
  };
  const resolvedHostedTenant = (req: import('node:http').IncomingMessage) => {
    if (!hostedTenantAuthorities) return { enabled: false as const };
    const hosts: string[] = [];
    for (let index = 0; index < req.rawHeaders.length; index += 2) {
      if (req.rawHeaders[index]?.toLowerCase() === 'host') {
        hosts.push(req.rawHeaders[index + 1] ?? '');
      }
    }
    if (hosts.length !== 1)
      return {
        enabled: true as const,
        error: 'tenant_authority_invalid' as const,
      };
    const authority = canonicalHostedAuthority(hosts[0]!);
    if (!authority)
      return {
        enabled: true as const,
        error: 'tenant_authority_invalid' as const,
      };
    const tenantId = Object.hasOwn(hostedTenantAuthorities, authority)
      ? hostedTenantAuthorities[authority]
      : undefined;
    return typeof tenantId === 'string' && tenantId.length > 0
      ? { enabled: true as const, tenantId }
      : { enabled: true as const, error: 'tenant_authority_unknown' as const };
  };
  const trustedTailscaleIdentity = (
    req: import('node:http').IncomingMessage,
  ) => {
    if (
      !trustedTailscaleServeOrigin ||
      !isLoopbackAddress(req.socket.remoteAddress)
    ) {
      return undefined;
    }
    let trustedOrigin: URL;
    let requestAuthority: URL;
    try {
      trustedOrigin = new URL(trustedTailscaleServeOrigin);
      requestAuthority = new URL(`https://${req.headers.host ?? ''}`);
    } catch {
      return undefined;
    }
    if (
      trustedOrigin.protocol !== 'https:' ||
      trustedOrigin.username ||
      trustedOrigin.password ||
      trustedOrigin.pathname !== '/' ||
      trustedOrigin.search ||
      trustedOrigin.hash ||
      requestAuthority.host !== trustedOrigin.host
    ) {
      return undefined;
    }
    if (req.headers['tailscale-funnel-request'] !== undefined) {
      return { rejected: true as const };
    }
    if (req.headers['tailscale-headers-info'] !== TAILSCALE_HEADERS_INFO_URL) {
      return undefined;
    }
    const login = req.headers['tailscale-user-login'];
    const displayName = req.headers['tailscale-user-name'];
    const safeText = (value: unknown, maxLength: number) =>
      typeof value === 'string' &&
      value === value.trim() &&
      value.length > 0 &&
      value.length <= maxLength &&
      !Array.from(value).some((character) => {
        const code = character.charCodeAt(0);
        return code <= 0x1f || code === 0x7f;
      });
    if (!safeText(login, 254)) return undefined;
    if (displayName !== undefined && !safeText(displayName, 128)) {
      return undefined;
    }
    return {
      rejected: false as const,
      identity: {
        provider: 'tailscale-serve' as const,
        login,
        ...(typeof displayName === 'string' ? { displayName } : {}),
      },
    };
  };

  // A wedged/unresponsive upstream would otherwise hang the client-facing
  // request indefinitely; surface a 504 instead once this much idle time
  // has elapsed on the upstream socket. This must apply ONLY to the
  // connection/response-header phase, not for the lifetime of a streaming
  // response: it is numerically equal to SSE_KEEPALIVE_INTERVAL_MS
  // (src-server/constants.ts) — the only source of socket activity an idle
  // SSE stream has — and an idle-socket timeout resets on activity in
  // *either* direction, so once headers arrive the timeout is deterministically
  // racing the backend's own heartbeat and wins every time (verified
  // empirically in code-review iteration 2's NEW HIGH: the timeout fires a
  // few ms before the first heartbeat can reset it). See the
  // `Content-Type`-based `proxyReq.setTimeout(0)` below, which disables the
  // timeout once a streaming SSE response is confirmed, while still
  // protecting non-SSE responses that hang mid-body.
  const PROXY_UPSTREAM_TIMEOUT_MS = waitLimits?.idleMs ?? 30_000;
  // Silence does not mean Station failed: installing a plugin or cloning a
  // repository takes minutes, and an answer of "unavailable" made the page say
  // that work had failed while it went on and succeeded. So once the idle time
  // above is up, this proxy asks Station itself, and waits on for as long as it
  // answers. `silenceMs` bounds how long Station may stay quiet, as a busy one
  // can for a while, and `totalMs` bounds the wait as a whole.
  const { probeEveryMs, silenceMs, totalMs } = waitLimits ?? {
    probeEveryMs: 10_000,
    silenceMs: 30_000,
    totalMs: 10 * 60_000,
  };
  // #263: the live readiness check's budget for the sibling backend's
  // `/api/system/identity` answer. It used to be 750ms against a call measured
  // at 0.12s-29s on a healthy, loaded host (every sample a correct 200), so a
  // live Station was reported unavailable whenever the host was busy. The
  // default is seconds-scale but stays under the 3s/4s client deadlines of the
  // callers that send no budget of their own (`station status`, the container
  // health check), so they receive a classified answer instead of aborting.
  // A caller with a longer deadline — the supervisor's 10s steady and 45s
  // confirmation probes — says so in READINESS_BUDGET_REQUEST_HEADER (the same
  // literal as the module's exported READINESS_BUDGET_HEADER, repeated because
  // this source is serialized into a standalone process). The clamp bounds
  // what an unauthenticated caller can make this proxy hold open: the ceiling
  // is the largest budget any in-repo caller states (36s, 80% of the
  // supervisor's 45s confirmation probe) with a little headroom, not a round
  // number chosen for its own sake. A caller that disconnects releases its
  // backend check at once (see checkLiveReady), so the ceiling only bounds
  // callers that stay connected.
  const READINESS_IDENTITY_BUDGET_MS = 2_500;
  const READINESS_IDENTITY_BUDGET_MIN_MS = 100;
  const READINESS_IDENTITY_BUDGET_MAX_MS = 40_000;
  const READINESS_BUDGET_REQUEST_HEADER = 'x-station-readiness-budget-ms';
  const securityHeaders = (nonce: string) => ({
    'Content-Security-Policy': documentCsp(nonce),
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  });

  // Deliberately a `const` arrow (not a `function` declaration) — NOT
  // because that avoids esbuild/tsx's dev-mode `__name(...)` helper
  // injection (it doesn't: `keepNames`, which tsx hard-codes on, wraps a
  // `const`-bound arrow function exactly the same way it wraps a `function`
  // declaration, confirmed by inspecting the real
  // `uiRequestHandler.toString()` output). The actual protection is the
  // `globalThis.__name = globalThis.__name || ((fn) => fn)` shim installed
  // in `buildUiServerScript`, ahead of this handler's serialized source, in
  // the spawned standalone `node -e` process (see `buildUiServerScript`)
  // where esbuild's own `__name` runtime helper does not exist. Do not
  // remove that shim under the assumption that avoiding named bindings here
  // is sufficient on its own — it is not.
  // The readiness envelope this proxy answers with whenever it is up and its
  // sibling host is not: 503 when the upstream request errored or no internal
  // token exists yet, 504 when the upstream request timed out (station#1654 —
  // that path used to answer `text/plain` "Gateway Timeout", which no client
  // could tell from any intermediary's 504).
  //
  // A same-function local, which is what makes it possible at all: an IMPORTED or
  // module-scope binding would be `undefined` in the spawned `node -e` UI process
  // this handler is serialized into, but a local of `uiRequestHandler` is carried
  // with it — the same empirically verified property `HOP_BY_HOP_HEADERS` and
  // `PROXY_UPSTREAM_TIMEOUT_MS` above rely on. So the bytes cannot come from
  // `@kontourai/station-contracts`, but they need not be repeated per call site.
  // `src-ui/src/lib/station-ui-proxy.ts` is the consumer, and
  // `lifecycle.test.ts` pins these exact bytes on both statuses.
  const answerHostUnavailable = (
    res: import('node:http').ServerResponse,
    status: number,
  ) => {
    if (res.headersSent || res.writableEnded || res.destroyed) return;
    const upload = uploadPolicy(
      res.req.method ?? '',
      (res.req.url ?? '/').split('?')[0],
    );
    res.writeHead(status, {
      'Content-Type': 'application/json',
      ...(upload ? { Connection: 'close' } : {}),
    });
    res.end(JSON.stringify(unavailableBody()));
  };
  // Until the host has answered once since this process began, it is
  // starting: a page that opens now was never connected.
  let hostAnswered = false;
  /** Why earlier starts failed, once there were a few; a person reads it. */
  const failedStarts = (): string | undefined => {
    if (!startRecordFile) return undefined;
    try {
      const record = JSON.parse(fs.readFileSync(startRecordFile, 'utf8'));
      return record.version === 1 &&
        record.failures >= 3 &&
        typeof record.says === 'string'
        ? record.says.slice(0, 300)
        : undefined;
    } catch {
      return undefined;
    }
  };
  /**
   * The update that this version is on trial for, or is being stopped for, for
   * the readiness answer alone. That answer asks nobody who they are: no
   * reason, time or path.
   */
  const updateUnderWay = () => {
    if (!updateRecord) return {};
    try {
      const { update } = JSON.parse(fs.readFileSync(updateRecord.file, 'utf8'));
      // Only the version that runs is ever stopped for an update, so while one
      // is `stopping` it is this one's, whatever its id. A record left behind
      // can't mislead: the launcher takes such an update on before it starts
      // any version (`recover` in station-launcher.mjs).
      if (
        update.status !== 'pending' ||
        (update.id !== updateRecord.id && update.phase !== 'stopping')
      )
        return {};
      const { requestId, fromVersion, targetVersion, phase, attempts, at } =
        update;
      return {
        update: {
          requestId: requestId ?? null,
          fromVersion,
          targetVersion,
          phase,
          attempts,
          ...(at ? { at } : {}),
        },
      };
    } catch {
      return {};
    }
  };
  const unavailableBody = () => {
    if (hostAnswered) return { ready: false, status: 'unavailable' };
    const says = failedStarts();
    return {
      ready: false,
      status: 'unavailable',
      starting: true,
      ...(says ? { failedStarts: says } : {}),
    };
  };
  const proxyToBackend = (
    req: import('node:http').IncomingMessage,
    res: import('node:http').ServerResponse,
    tenantId?: string,
  ) => {
    if (!internalApiToken) {
      answerHostUnavailable(res, 503);
      return;
    }
    const tailscaleIngress = trustedTailscaleIdentity(req);
    if (tailscaleIngress?.rejected) {
      res.writeHead(403, {
        Connection: 'close',
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(
        JSON.stringify({ error: { code: 'tailscale_funnel_forbidden' } }),
      );
      return;
    }
    const ingressIdentity = tailscaleIngress?.identity;
    const browserVisibleHost = req.headers.host;
    // Read before anything is stripped: did the hop in front of this proxy
    // forward the request?
    const clientForwarded = Object.keys(req.headers).some(
      (name) =>
        CLIENT_FORWARDING_HEADERS.includes(name) ||
        name.startsWith('tailscale-'),
    );
    const headers: Record<string, string | string[] | undefined> = {
      ...req.headers,
      host: `127.0.0.1:${upstreamPort}`,
    };
    for (const name of HOP_BY_HOP_HEADERS) {
      delete headers[name];
    }
    // Never relay caller-supplied Station attestation. This proxy is the only
    // component allowed to classify its directly connected client.
    delete headers[INTERNAL_TOKEN_HEADER];
    delete headers[INTERNAL_CALLER_HEADER];
    delete headers[INTERNAL_INGRESS_IDENTITY_HEADER];
    delete headers[INTERNAL_PROXY_PEER_HEADER];
    delete headers[INTERNAL_PROXY_FORWARDED_HOST_HEADER];
    delete headers[INTERNAL_PROXY_CLIENT_FORWARDED_HEADER];
    delete headers[INTERNAL_TENANT_HEADER];
    delete headers[INTERNAL_ORCHESTRATION_THREAD_HEADER];
    for (const name of Object.keys(headers)) {
      if (name.startsWith('tailscale-')) delete headers[name];
    }
    headers[INTERNAL_TOKEN_HEADER] = internalApiToken;
    // The UI listener proxies ordinary browser traffic, never an internal
    // caller. Its client socket and Host describe network shape, not
    // authority: SSH -L can make a remote client satisfy both predicates.
    // Preserve an explicit remote marker so the backend treats every browser
    // proxy hop as requiring its own device-session or bearer credential.
    // Only a genuine direct internal consumer that already possesses the
    // per-boot token may present the separate `local` attestation.
    headers[INTERNAL_CALLER_HEADER] = 'remote';
    if (tenantId) headers[INTERNAL_TENANT_HEADER] = tenantId;
    // station#1490: the upstream cannot see this proxy's client, and pairing
    // approval turns on where that client was. The proxy caller marker is
    // deliberately always `remote`, so report the raw address and let the
    // upstream's own off-box predicate judge it.
    if (req.socket.remoteAddress) {
      headers[INTERNAL_PROXY_PEER_HEADER] = req.socket.remoteAddress;
    }
    // Set only after the client-supplied copy was deleted above, so this is
    // always this proxy's own observation of its client's Host.
    if (browserVisibleHost) {
      headers[INTERNAL_PROXY_FORWARDED_HOST_HEADER] = browserVisibleHost;
    }
    if (clientForwarded) headers[INTERNAL_PROXY_CLIENT_FORWARDED_HEADER] = '1';
    if (ingressIdentity) {
      headers[INTERNAL_INGRESS_IDENTITY_HEADER] = Buffer.from(
        JSON.stringify(ingressIdentity),
      ).toString('base64url');
    }
    const mediaUpload = uploadPolicy(
      req.method ?? '',
      (req.url ?? '/').split('?')[0],
    );
    let upstreamResponded = false;
    let timedOut = false;
    let waitingSince: number | undefined;
    let upstreamResponse: import('node:http').IncomingMessage | undefined;
    const proxyReq = http.request(
      {
        host: '127.0.0.1',
        port: upstreamPort,
        path: req.url,
        method: req.method,
        headers,
        timeout: mediaUpload?.idleMs ?? PROXY_UPSTREAM_TIMEOUT_MS,
      },
      (proxyRes) => {
        upstreamResponse = proxyRes;
        try {
          if (res.headersSent || res.writableEnded || res.destroyed) {
            proxyRes.destroy();
            proxyReq.destroy();
            return;
          }
          upstreamResponded = true;
          hostAnswered = true;
          // The idle timeout above exists to bound the connection/header
          // phase against a wedged upstream — it must not keep running once a
          // genuine streaming response is underway, or it will always lose
          // the race against a periodic heartbeat exactly as long as itself
          // (see the comment on PROXY_UPSTREAM_TIMEOUT_MS above). Disable it
          // now, the moment headers confirm this is an SSE stream; a non-SSE
          // response that hangs mid-body still keeps the timeout's
          // protection, since SSE is the only response shape here designed to
          // idle for tens of seconds at a time.
          const contentType = proxyRes.headers['content-type'];
          if (
            typeof contentType === 'string' &&
            contentType.startsWith('text/event-stream')
          ) {
            proxyReq.setTimeout(0);
          } else if (waitingSince !== undefined) {
            // A request tells of its idle time only once, and that was when
            // `waitWhileStationAnswers` began. So the body has its own. While
            // the browser still takes what it has, Station isn't the silent one.
            const idle = setTimeout(
              () => (res.writableNeedDrain ? idle.refresh() : giveUp()),
              PROXY_UPSTREAM_TIMEOUT_MS,
            );
            proxyRes.on('data', () => idle.refresh());
            proxyRes.once('close', () => clearTimeout(idle));
          }
          res.writeHead(proxyRes.statusCode || 502, {
            ...proxyRes.headers,
            ...(mediaUpload && (proxyRes.statusCode ?? 502) >= 400
              ? { connection: 'close' }
              : {}),
          });
          // Pipe without buffering so SSE chunks stream through as they
          // arrive instead of waiting for the upstream stream to end.
          proxyRes.pipe(res);
          // An upstream error arriving *after* headers are already flushed
          // (mid-stream, e.g. the backend process dies mid-SSE) can't be
          // turned into a fresh status code — just tear the client-facing
          // response down instead of leaving it hanging open.
          proxyRes.on('error', () => {
            if (!res.writableEnded) res.destroy();
          });
        } catch (error) {
          proxyRes.destroy();
          answerRequestFailure(res, error);
        }
      },
    );
    req.once('end', () => {
      if (mediaUpload && !upstreamResponded)
        proxyReq.setTimeout(mediaUpload.responseMs);
    });
    const giveUp = () => {
      timedOut = true;
      proxyReq.destroy(new Error('Upstream request timed out'));
    };
    // The request itself is never sent again: whatever it asked for may be done.
    const waitWhileStationAnswers = () => {
      const started = Date.now();
      waitingSince = started;
      let lastAnswer = started;
      let next: ReturnType<typeof setTimeout> | undefined;
      const over = () => upstreamResponded || proxyReq.destroyed;
      const ask = () => {
        if (over()) return;
        checkLiveReady(tenantId, silenceMs, res, (state) => {
          if (over()) return;
          const now = Date.now();
          if (state === 'ready') lastAnswer = now;
          if (now - lastAnswer >= silenceMs || now - started >= totalMs) {
            giveUp();
            return;
          }
          next = setTimeout(ask, probeEveryMs);
        });
      };
      proxyReq.once('close', () => {
        if (next) clearTimeout(next);
      });
      ask();
    };
    proxyReq.on('timeout', () => {
      // An upload still arriving, and an answer that stopped halfway, keep the
      // plain limit: there the silence is the failure.
      if (mediaUpload || upstreamResponded || !req.complete) giveUp();
      else waitWhileStationAnswers();
    });
    proxyReq.on('error', () => {
      if (res.writableEnded || res.destroyed) return;
      if (res.headersSent) {
        upstreamResponse?.unpipe(res);
        res.destroy();
        return;
      }
      if (timedOut) {
        // station#1654: this used to answer `text/plain` "Gateway Timeout",
        // which is byte-identical to what any intermediary between the browser
        // and this proxy emits — so no client could tell THIS proxy's timeout
        // from a stranger's, and `src-ui/src/lib/station-ui-proxy.ts` had
        // nothing to recognise. It declined the answer, the browser's session
        // gate read a non-OK response as "this browser has no access", and a
        // slow host was reported as a browser that needed to pair.
        //
        // The signal is the ENVELOPE, deliberately the same one the error path
        // below has always sent: both statuses mean "this proxy is up, its
        // sibling host could not answer", and the status is what separates the
        // causes. Nothing derives a `reason` field, so there is none.
        answerHostUnavailable(res, 504);
        return;
      }
      answerHostUnavailable(res, 503);
    });
    // A local receive timeout can finish the response before the body ends.
    // Release forwarding on that finish, or on a client disconnect. Request
    // 'close' alone also fires for fully consumed bodies and cannot own this.
    const stopForwarding = () => {
      if ((!req.complete || !res.writableEnded) && !proxyReq.destroyed) {
        req.unpipe(proxyReq);
        proxyReq.destroy();
      }
    };
    res.once('finish', stopForwarding);
    res.once('close', stopForwarding);
    req.pipe(proxyReq);
  };

  const answerRequestFailure = (
    res: import('node:http').ServerResponse,
    error: unknown,
  ) => {
    const code =
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      typeof error.code === 'string' &&
      /^[A-Z0-9_]{1,64}$/.test(error.code)
        ? error.code
        : 'UNKNOWN';
    console.error(`UI request failed (${code})`);
    if (res.writableEnded || res.destroyed) return;
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(500, {
      'Content-Type': 'text/plain',
      'Cache-Control': 'no-store',
      Connection: 'close',
    });
    res.end('Internal server error');
  };

  const serve = (
    req: import('node:http').IncomingMessage,
    res: import('node:http').ServerResponse,
    tenantId?: string,
  ) => {
    if (res.headersSent || res.writableEnded || res.destroyed) return;
    const u = (req.url ?? '/').split('?')[0];
    const resolved = containedAsset(u === '/' ? '/index.html' : u);
    if (resolved.rejected) {
      res.writeHead(400, {
        'Content-Type': 'text/plain',
        'Cache-Control': 'no-store',
      });
      res.end('Bad request');
      return;
    }
    let p = resolved.candidate;
    const exists = fs.existsSync(p) && !fs.statSync(p).isDirectory();
    if (!exists) {
      const method = (req.method || 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') {
        proxyToBackend(req, res, tenantId);
        return;
      }
      const accept = req.headers.accept || '*/*';
      const prefersHtml = accept.startsWith('text/html');
      if (
        prefersHtml &&
        backendNavigationPrefixes.some(
          (prefix: string) => u === prefix || u.startsWith(`${prefix}/`),
        )
      ) {
        proxyToBackend(req, res, tenantId);
        return;
      }
      if (!prefersHtml) {
        const isBackendPath = backendPrefixes.some(
          (prefix: string) => u === prefix || u.startsWith(`${prefix}/`),
        );
        if (isBackendPath) {
          proxyToBackend(req, res, tenantId);
          return;
        }
        res.writeHead(404, {
          'Content-Type': 'text/plain',
          'Cache-Control': 'no-cache',
        });
        res.end('Not found');
        return;
      }
      const fallback = containedAsset('/index.html');
      if (
        fallback.rejected ||
        !fs.existsSync(fallback.candidate) ||
        !fs.statSync(fallback.candidate).isFile()
      ) {
        res.writeHead(404, {
          'Content-Type': 'text/plain',
          'Cache-Control': 'no-store',
        });
        res.end('Not found');
        return;
      }
      p = fallback.candidate;
    }
    const ext = path.extname(p);
    const nonce = crypto.randomBytes(16).toString('base64');
    if (ext === '.html') {
      let html = fs.readFileSync(p, 'utf-8');
      const nonceInject = inject.replace(
        '<script>',
        `<script nonce="${nonce}">`,
      );
      html = html.replace('<head>', `<head>${nonceInject}`);
      res.writeHead(200, {
        'Content-Type': 'text/html',
        'Cache-Control': 'no-cache',
        ...securityHeaders(nonce),
      });
      res.end(html);
    } else {
      const relative = path
        .relative(canonicalRoot, p)
        .split(path.sep)
        .join('/');
      const immutable = immutableAsset.test(relative);
      const quality = new Map<string, number>();
      for (const item of (req.headers['accept-encoding'] ?? '').split(',')) {
        const [coding, ...parameters] = item.trim().toLowerCase().split(';');
        if (!coding) continue;
        const q = parameters.find((parameter) =>
          parameter.trim().startsWith('q='),
        );
        const value = q ? Number(q.trim().slice(2)) : 1;
        quality.set(
          coding,
          Number.isFinite(value) && value >= 0 && value <= 1 ? value : 0,
        );
      }
      const weight = (coding: string) =>
        quality.get(coding) ?? quality.get('*') ?? 0;
      let encoding: string | undefined;
      // Reuse the same realpath containment check for sidecars, including symlinks.
      for (const [coding, suffix] of [
        ['br', '.br'],
        ['gzip', '.gz'],
      ].sort((a, b) => weight(b[0]!) - weight(a[0]!))) {
        if (
          weight(coding!) <= 0 ||
          (quality.get('identity') ?? 0) > weight(coding!)
        )
          continue;
        const sidecar = containedAsset(`/${relative}${suffix}`);
        if (
          !sidecar.rejected &&
          fs.existsSync(sidecar.candidate) &&
          fs.statSync(sidecar.candidate).isFile()
        ) {
          p = sidecar.candidate;
          encoding = coding;
          break;
        }
      }
      if (
        !encoding &&
        (quality.get('identity') === 0 ||
          (quality.get('*') === 0 && !quality.has('identity')))
      ) {
        res.writeHead(406, {
          Vary: 'Accept-Encoding',
          'Cache-Control': 'no-store',
        });
        res.end();
        return;
      }
      const info = fs.statSync(p);
      const etag = `W/"${info.size.toString(16)}-${info.mtimeMs.toString(16)}-${encoding ?? 'identity'}"`;
      const headers = {
        'Content-Type': mime[ext] || 'application/octet-stream',
        'Cache-Control': immutable
          ? 'public, max-age=31536000, immutable'
          : 'no-cache',
        Vary: 'Accept-Encoding',
        ETag: etag,
        ...(encoding ? { 'Content-Encoding': encoding } : {}),
        ...securityHeaders(nonce),
      };
      const matches = (req.headers['if-none-match'] ?? '')
        .split(',')
        .some(
          (value) =>
            value.trim() === '*' ||
            value.trim().replace(/^W\//, '') === etag.replace(/^W\//, ''),
        );
      if ((req.method === 'GET' || req.method === 'HEAD') && matches) {
        res.writeHead(304, headers);
        res.end();
        return;
      }
      if (req.method === 'HEAD') {
        res.writeHead(200, { ...headers, 'Content-Length': info.size });
        res.end();
      } else {
        const stream = fs.createReadStream(p);
        stream.once('error', (error) => answerRequestFailure(res, error));
        res.once('close', () => stream.destroy());
        stream.once('open', () => {
          if (res.headersSent || res.writableEnded || res.destroyed) {
            stream.destroy();
            return;
          }
          res.writeHead(200, { ...headers, 'Content-Length': info.size });
          stream.pipe(res);
        });
      }
    }
  };

  const declaredReady = async () => {
    if (!readinessFile || !identity) return true;
    let fd: number | undefined;
    try {
      if (process.platform === 'win32') {
        const content = await deps.readPrivateReadiness?.();
        if (content === null || content === undefined) return false;
        const state = JSON.parse(content);
        return (
          state?.health?.status === 'ready' &&
          state?.health?.sha === identity.sha
        );
      }
      fd = fs.openSync(
        readinessFile,
        fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0),
      );
      const info = fs.fstatSync(fd);
      if (
        !info.isFile() ||
        (typeof process.getuid === 'function' &&
          info.uid !== process.getuid()) ||
        (info.mode & 0o077) !== 0
      ) {
        return false;
      }
      const state = JSON.parse(fs.readFileSync(fd, 'utf8'));
      return (
        state?.health?.status === 'ready' && state?.health?.sha === identity.sha
      );
    } catch {
      return false;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  };
  const readinessBudgetMs = (req: import('node:http').IncomingMessage) => {
    const raw = req.headers[READINESS_BUDGET_REQUEST_HEADER];
    if (typeof raw !== 'string' || !/^\d{1,9}$/.test(raw)) {
      return READINESS_IDENTITY_BUDGET_MS;
    }
    return Math.min(
      READINESS_IDENTITY_BUDGET_MAX_MS,
      Math.max(READINESS_IDENTITY_BUDGET_MIN_MS, Number(raw)),
    );
  };
  // #263: three outcomes, because the probe observes three different things.
  //  - 'ready': the backend answered 200 with this exact boot triple.
  //  - 'unavailable': nothing is declared ready, the connection was refused or
  //    errored, the backend answered anything but a 200, or it answered with a
  //    DIFFERENT boot triple (a lost port race). A mismatch is decided the
  //    moment the answer arrives and never waits on the budget — that
  //    fail-closed answer is the safety property this check exists for.
  //  - 'degraded': the connection to the backend port was established but no
  //    complete answer arrived within the budget. That is the busy-host shape
  //    measured in #263, and it is NOT identity evidence: a wedged event loop
  //    or a foreign process looks the same. So it never becomes `ready`; it is
  //    reported distinctly, and only the navigation gate treats it as usable.
  //    A connect that never completed is still 'unavailable' — nothing was
  //    observed answering at all.
  const checkLiveReady = (
    tenantId: string | undefined,
    budgetMs: number,
    res: import('node:http').ServerResponse,
    callback: (state: 'ready' | 'degraded' | 'unavailable') => void,
  ) => {
    const respond = (state: 'ready' | 'degraded' | 'unavailable') => {
      try {
        callback(state);
      } catch (error) {
        answerRequestFailure(res, error);
      }
    };
    if (!internalApiToken) {
      respond('unavailable');
      return;
    }
    let settled = false;
    let connected = false;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let request: import('node:http').ClientRequest | undefined;
    const finish = (state: 'ready' | 'degraded' | 'unavailable') => {
      if (settled) return;
      settled = true;
      if (state === 'ready') hostAnswered = true;
      if (deadline) clearTimeout(deadline);
      res.off('close', abandon);
      respond(state);
    };
    deadline = setTimeout(() => {
      finish(connected ? 'degraded' : 'unavailable');
      request?.destroy();
    }, budgetMs);
    // The caller went away before an answer was written: nobody is waiting
    // for this check, so release the backend socket and the timer now rather
    // than holding both until the budget runs out. Same signal, for the same
    // reason, as `proxyToBackend`'s `res.on('close')` above.
    const abandon = () => {
      if (res.writableEnded || settled) return;
      settled = true;
      if (deadline) clearTimeout(deadline);
      request?.destroy();
    };
    res.once('close', abandon);
    void declaredReady()
      .then((ready) => {
        if (settled) return;
        if (!ready) {
          finish('unavailable');
          return;
        }
        request = http.request(
          {
            host: '127.0.0.1',
            port: upstreamPort,
            path: '/api/system/identity',
            method: 'GET',
            // This connection is made only to the sibling loopback backend. Use
            // the per-boot internal credential instead of treating loopback as
            // authority: it recreates this UI process's own internal token and, in
            // hosted mode, its already-resolved tenant attestation. Ordinary local
            // mode still authenticates explicitly, and no browser caller headers
            // are ever forwarded.
            headers: {
              [INTERNAL_TOKEN_HEADER]: internalApiToken,
              [INTERNAL_CALLER_HEADER]: 'local',
              ...(tenantId ? { [INTERNAL_TENANT_HEADER]: tenantId } : {}),
            },
          },
          (response) => {
            let raw = '';
            response.setEncoding('utf8');
            response.on('data', (chunk) => (raw += chunk));
            // A backend that dies mid-answer is a failed connection, not a slow
            // one: settle now rather than at the deadline as 'degraded'. `close`
            // alone covers it — it follows every abort, errored or not — and a
            // second `error` listener would only be redundant, untestable cover.
            response.once('close', () => {
              if (!response.complete) finish('unavailable');
            });
            response.on('end', () => {
              try {
                const upstreamIdentity = JSON.parse(raw);
                // A supervised backend may hand off to a rebuilt bundle: its
                // sha changes while the boot id this start minted does not.
                finish(
                  response.statusCode === 200 &&
                    (identity?.supervised === true ||
                      (upstreamIdentity?.sha ?? upstreamIdentity?.fullSha) ===
                        identity?.sha) &&
                    upstreamIdentity?.bootId === identity?.bootId &&
                    upstreamIdentity?.instanceId === identity?.instanceId
                    ? 'ready'
                    : 'unavailable',
                );
              } catch {
                finish('unavailable');
              }
            });
          },
        );
        // A pooled keep-alive socket arrives already connected; a fresh one
        // reports it through `connect`.
        request.once('socket', (socket) => {
          if (!socket.connecting) connected = true;
          else socket.once('connect', () => (connected = true));
        });
        request.once('error', () => finish('unavailable'));
        request.end();
      })
      .catch(() => {
        finish('unavailable');
        request?.destroy();
      });
  };
  const unavailable = (
    res: import('node:http').ServerResponse,
    html: boolean,
    more: object = {},
  ) => {
    if (res.headersSent || res.writableEnded || res.destroyed) return;
    res.writeHead(503, {
      'Content-Type': html ? 'text/html; charset=utf-8' : 'application/json',
      'Cache-Control': 'no-store',
    });
    res.end(
      html
        ? hostAnswered
          ? '<!doctype html><meta http-equiv="refresh" content="3"><title>Station recovering</title><main><h1>Station is recovering</h1><p>This page opens by itself.</p></main>'
          : '<!doctype html><meta http-equiv="refresh" content="3"><title>Station is starting</title><main><h1>Station is starting</h1><p>This page opens by itself.</p>' +
            (failedStarts() ?? '')
              .replace(/[&<>]/g, (char) => `&#${char.charCodeAt(0)};`)
              .replace(/^(.+)$/, '<p>$1</p>') +
            '</main>'
        : JSON.stringify({ ...unavailableBody(), ...more }),
    );
  };
  return (
    req: import('node:http').IncomingMessage,
    res: import('node:http').ServerResponse,
  ) => {
    res.on('error', () => res.destroy());
    try {
      let decodedPath: string;
      try {
        decodedPath = decodeURIComponent((req.url ?? '/').split('?')[0]!);
      } catch {
        decodedPath = '';
      }
      if (
        !decodedPath ||
        backendExcludedPrefixes.some(
          (prefix) =>
            decodedPath === prefix || decodedPath.startsWith(`${prefix}/`),
        )
      ) {
        res.writeHead(404, {
          'Content-Type': 'text/plain',
          'Cache-Control': 'no-store',
        });
        res.end('Not found');
        return;
      }
      const hostedTenant = resolvedHostedTenant(req);
      let tenantId: string | undefined;
      if (hostedTenant.enabled) {
        if ('error' in hostedTenant) {
          res.writeHead(421, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
          });
          res.end(JSON.stringify({ error: { code: hostedTenant.error } }));
          return;
        }
        tenantId = hostedTenant.tenantId;
      }
      const pathname = (req.url ?? '/').split('?')[0];
      if (pathname === '/__station/identity') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify(identity ?? null));
        return;
      }
      if (pathname === '/api/system/readiness') {
        checkLiveReady(tenantId, readinessBudgetMs(req), res, (state) => {
          if (res.headersSent || res.writableEnded || res.destroyed) return;
          const update = updateUnderWay();
          if (state === 'unavailable') {
            unavailable(res, false, update);
            return;
          }
          // #263: 'degraded' keeps `ready: false` AND a 503. Identity was not
          // confirmed, and a checker that reads only the status code (a load
          // balancer, an orchestrator probe) cannot tell a busy backend from a
          // wedged one — a 200 here would report a hung event loop healthy
          // forever. Every in-repo checker requires `status: 'ready'`, so the
          // body is where the distinction lives for anything that can read it.
          res.writeHead(state === 'ready' ? 200 : 503, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
          });
          res.end(
            JSON.stringify(
              state === 'ready'
                ? { ready: true, status: 'ready', ...update }
                : { ready: false, status: 'degraded', ...update },
            ),
          );
        });
        return;
      }
      const isNavigation =
        (req.method === 'GET' || req.method === 'HEAD') &&
        (req.headers.accept ?? '').startsWith('text/html');
      if (readinessFile && isNavigation) {
        // #263: a degraded backend still gets the app shell. The recovery
        // document is for a backend that is down or is not ours; replacing the
        // whole UI because the host is slow is what made a running Station look
        // dead. Serving the shell grants nothing new: API calls are proxied (and
        // bounded) exactly as they are for any other page load.
        checkLiveReady(tenantId, READINESS_IDENTITY_BUDGET_MS, res, (state) =>
          state === 'unavailable'
            ? unavailable(res, true)
            : serve(req, res, tenantId),
        );
        return;
      }
      serve(req, res, tenantId);
    } catch (error) {
      answerRequestFailure(res, error);
    }
  };
}

/**
 * The inline bootstrap injected into every HTML response the UI shell serves.
 *
 * It deliberately does NOT publish the response's CSP nonce to page code
 * (station#4287). It used to — `window.__STATION_CSP_NONCE__` — so that the
 * plugin registry could fetch a bundle's bytes and run them as an inline
 * `<script>` carrying the shell's nonce. A global holding the nonce is
 * readable by EVERY script in the document, plugin bundles included, and a
 * script holding a nonce can mint further nonce'd scripts, remote ones
 * included: the one thing `script-src` is here to refuse. The registry now
 * loads same-origin bundles by URL (`'self'` admits them on its own), so
 * nothing in the page needs the nonce and the shell stops handing it out.
 *
 * The bootstrap also removes its own element, because the nonce survives on
 * that element's `nonce` IDL property after nonce hiding blanks the content
 * attribute — leaving the element in the document would publish the same
 * value one `document.scripts` walk away.
 *
 * Consequence, deliberately fail-closed: with `STATION_API_BASE` pointed at a
 * DIFFERENT loopback origin than the shell, the registry's cross-origin path
 * can no longer find a nonce, so an in-process plugin bundle does not execute
 * under this CSP. Plugins report as degraded rather than running with the
 * shell's nonce in hand.
 */
export function buildUiBootstrapScript(opts: {
  apiBaseOverride?: string;
}): string {
  const statements = [
    ...(opts.apiBaseOverride
      ? [`window.__API_BASE__=${JSON.stringify(opts.apiBaseOverride)}`]
      : []),
    'document.currentScript.remove()',
    // A bundler may wrap inner functions in a name helper the page lacks.
    `(()=>{const __name=(f)=>f;(${watchEntryFile.toString()})(window,(${pageReloads.toString()})(window))})()`,
  ].join(';');
  return `<script>${statements}</script>`;
}

/**
 * #3994: forward the terminal socket's WebSocket upgrade through the UI
 * server to the API listener, so a browser that reached Station through this
 * proxy (a tailnet name, a reverse proxy, a phone) opens the same-origin
 * socket. Only that exact path is forwarded; every other upgrade is dropped.
 * The socket is admitted by the single-use ticket the gateway redeems, never
 * by this hop, so every `x-station-*`, `tailscale-*` and forwarding header is
 * stripped rather than attested. Self-contained: it is serialized into the
 * spawned server with `Function.prototype.toString`.
 */
export function configureTerminalUpgrade(
  server: {
    on(
      event: 'upgrade',
      listener: (
        request: import('node:http').IncomingMessage,
        socket: import('node:stream').Duplex,
        head: Buffer,
      ) => void,
    ): unknown;
  },
  net: { connect(port: number, host: string): import('node:net').Socket },
  upstreamPort: number,
): void {
  const terminalSocketPath = '/api/terminal/socket';
  server.on('upgrade', (request, socket, head) => {
    if (
      request.url !== terminalSocketPath ||
      String(request.headers.upgrade ?? '').toLowerCase() !== 'websocket'
    ) {
      socket.destroy();
      return;
    }
    const lines = [`GET ${terminalSocketPath} HTTP/1.1`];
    for (let index = 0; index < request.rawHeaders.length; index += 2) {
      const name = request.rawHeaders[index] ?? '';
      const lower = name.toLowerCase();
      if (
        lower === 'host' ||
        lower === 'forwarded' ||
        lower.startsWith('x-forwarded-') ||
        lower.startsWith('x-station-') ||
        lower.startsWith('tailscale-')
      )
        continue;
      lines.push(`${name}: ${request.rawHeaders[index + 1] ?? ''}`);
    }
    lines.push(`Host: 127.0.0.1:${upstreamPort}`);
    const upstream = net.connect(upstreamPort, '127.0.0.1');
    const close = () => {
      socket.destroy();
      upstream.destroy();
    };
    upstream.once('connect', () => {
      upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on('error', close);
    upstream.on('close', close);
    socket.on('error', close);
    socket.on('close', close);
  });
}

/**
 * Build the `node -e` source string for the spawned UI server, serializing the
 * shared {@link uiRequestHandler} so the live server and tests share one
 * implementation.
 *
 * HTML responses carry {@link buildUiBootstrapScript}'s inline bootstrap, which
 * is emitted only when an explicit `window.__API_BASE__` override
 * (`STATION_API_BASE`) is configured; otherwise the client keeps its
 * same-origin default (`window.location.origin`) and no inline script is
 * served at all. `upstreamPort` is always the sibling server process's port and
 * is used by the reverse proxy regardless of whether an override is set.
 */
export function buildUiServerScript(opts: {
  uiDir: string;
  apiBaseOverride?: string;
  upstreamPort: number;
  uiPort: number;
  host?: string;
  readinessFile?: string;
  startRecordFile?: string;
  /** The launcher's record, and the update in it that this version came with. */
  updateRecord?: { file: string; id?: string };
  identity?: SupervisedBootIdentity;
  hostedTenantAuthorities?: Record<string, string>;
  /** Exit when the IPC channel from the launcher that started it closes. */
  exitWithLauncher?: boolean;
}): string {
  const inject = buildUiBootstrapScript(
    opts.apiBaseOverride !== undefined
      ? { apiBaseOverride: opts.apiBaseOverride }
      : {},
  );
  // esbuild/tsx's dev transpilation of this source file injects a helper
  // call (commonly named __name) around named or name-inferred functions
  // (e.g. a const bound to an arrow function) so the function's name
  // property survives bundling. That helper is normally provided by
  // esbuild's own runtime, which does not exist in the standalone node -e
  // process this script is handed to, so it is shimmed as a no-op below,
  // ahead of uiRequestHandler.toString() (which carries any injected calls
  // along with it), so it runs unmodified there too.
  const nameHelperShim =
    'globalThis.__name = globalThis.__name || ((fn) => fn);';
  return `
    ${nameHelperShim}
    const http=require('http'),crypto=require('crypto'),fs=require('fs'),path=require('path');
    const {dir,mime,inject,upstreamPort,backendPrefixes,backendExcludedPrefixes,backendNavigationPrefixes,immutableAssetPattern,readinessFile,startRecordFile,updateRecord,identity,guardFallbackDirectory,stagedGuard,workerExecutable,workerArguments,workerTimeoutMs,hostedTenantAuthorities,mediaUploadPolicies,uiPort,host}=${JSON.stringify(
      {
        dir: opts.uiDir,
        mime: UI_MIME_TYPES,
        inject,
        upstreamPort: opts.upstreamPort,
        backendPrefixes: UI_PROXY_BACKEND_PREFIXES,
        backendExcludedPrefixes: UI_PROXY_EXCLUDED_PREFIXES,
        backendNavigationPrefixes: UI_PROXY_BACKEND_NAVIGATION_PREFIXES,
        immutableAssetPattern: UI_IMMUTABLE_ASSET_PATTERN.source,
        readinessFile: opts.readinessFile,
        startRecordFile: opts.startRecordFile,
        updateRecord: opts.updateRecord,
        identity: opts.identity,
        guardFallbackDirectory: import.meta.dirname,
        stagedGuard:
          process.platform === 'win32' ? resolveWindowsBirthHelper() : null,
        workerExecutable: windowsSystemUtilityPath('powershell'),
        workerArguments: opts.readinessFile
          ? buildWindowsPrivateFileReadCommand(opts.readinessFile)
          : [],
        workerTimeoutMs: WINDOWS_TRUST_COMMAND_TIMEOUT_MS,
        hostedTenantAuthorities: opts.hostedTenantAuthorities,
        mediaUploadPolicies: MEDIA_UPLOAD_POLICIES,
        uiPort: opts.uiPort,
        host: opts.host ?? '0.0.0.0',
      },
    )};
    const immutableAsset=new RegExp(immutableAssetPattern);
    const documentCsp=${uiDocumentContentSecurityPolicy.toString()};
    const launchReadinessWorker=process.platform==='win32'?(${createWindowsOwnedWorkerLauncher.toString()})({spawn:require('child_process').spawn,resolveGuard:(${createWindowsCommandGuardResolver.toString()})({sourceDirectory:dir,fallbackDirectory:guardFallbackDirectory,stagedGuard}),timeoutMs:workerTimeoutMs}):undefined;
    const readinessReader=process.platform==='win32'&&readinessFile&&identity?(${createWindowsReadinessReader.toString()})({launch:(signal)=>launchReadinessWorker(workerExecutable,workerArguments,signal),timeoutMs:workerTimeoutMs}):undefined;
    const readPrivateReadiness=readinessReader?.read;
    const readinessWarmup=readinessReader?.read();
    const internalApiToken=process.env.STATION_INTERNAL_API_TOKEN;
    const trustedTailscaleServeOrigin=process.env.STATION_TRUSTED_TAILSCALE_SERVE_ORIGIN;
    const classifyMediaUpload=${mediaUploadPolicy.toString()};
    const uploadPolicy=(method,path)=>classifyMediaUpload(method,path,mediaUploadPolicies);
    const uiRequestHandler=(deps)=>(${createUiRequestHandler.toString()})(deps,uploadPolicy);
    const server=http.createServer(uiRequestHandler({http,crypto,fs,path,dir,mime,inject,upstreamPort,backendPrefixes,backendExcludedPrefixes,backendNavigationPrefixes,readinessFile,startRecordFile,updateRecord,identity,internalApiToken,trustedTailscaleServeOrigin,hostedTenantAuthorities,immutableAsset,documentCsp,readPrivateReadiness}));
    server.once('close',()=>readinessReader?.close());
    process.once('exit',()=>readinessReader?.close());
    (${configureHttpReceive.toString()})(server,uploadPolicy,mediaUploadPolicies.walkthrough.totalMs);
    (${configureHttpKeepAlive.toString()})(server);
    (${configureTerminalUpgrade.toString()})(server,require('net'),upstreamPort);
    Promise.resolve(readinessWarmup).then(()=>server.listen(uiPort,host));
    ${opts.exitWithLauncher ? "if(process.connected)process.on('disconnect',()=>process.exit(0));else process.exit(0);" : ''}
  `;
}

export interface BuildManifest {
  branch: string;
  builtAt: string;
  sha: string;
}

export interface InstanceStateRecord {
  baseDir: string;
  bootId?: string;
  build: BuildManifest | null;
  cwd: string;
  host: string;
  homeSource: LifecycleHomeSource;
  instanceId: string;
  lifecycleJournal?: string;
  priorPidFile?: boolean;
  logFile?: string;
  serverPid: number | null;
  serverFingerprint?: ProcessFingerprint;
  serverPort: number;
  /**
   * The consent listener's port (station#3677). Optional because records
   * written by earlier builds predate it; readers default it to
   * `serverPort + 3`, the same derivation the runtime uses.
   */
  consentPort?: number;
  startedAt: string;
  statePath: string;
  stateIdentity?: { dev: number; ino: number };
  stateContent?: string;
  uiPid: number | null;
  uiFingerprint?: ProcessFingerprint;
  uiPort: number;
  readinessFile?: string;
  hostedProbeAuthority?: string;
  /**
   * The server runs under the Station process supervisor: `serverPid` and
   * `serverFingerprint` are the supervisor's, which owns the instance while
   * core server generations come and go beneath it. Absent for a direct
   * start, including every record an earlier CLI wrote.
   */
  supervised?: boolean;
}

/**
 * One identity probe's outcome. `identity-mismatch` means a process answered
 * the HTTP exchange but reported a different boot identity — positive evidence
 * that something other than the supervised child owns the port. `unreachable`
 * covers everything else (timeout, connection error, non-2xx, bad body) and is
 * deliberately NOT death evidence on its own: a busy host can stall an HTTP
 * round-trip long past any fixed budget while the child stays healthy
 * (station#1846).
 */
export type IdentityProbeOutcome =
  | 'ok'
  | 'identity-mismatch'
  | 'http-auth-refused'
  | 'unreachable';

export interface CollectedChildStatus {
  /**
   * Whether the child's port accepted (or at least did not refuse) a raw TCP
   * connection. Only a definitive refusal reports false; see
   * probeTcpListenerOnce. Always true when the identity probe succeeded.
   */
  listening: boolean;
  pid: number | null;
  probe: IdentityProbeOutcome;
  reachable: boolean;
}

/**
 * Which Station answered. For a supervised instance the sha is the build
 * the record last knew, not part of the identity (see `UiServerDeps.identity`).
 */
interface SupervisedBootIdentity {
  instanceId: string;
  sha: string;
  bootId: string;
  supervised?: boolean;
}

export interface CollectedInstanceStatus {
  bootId?: string;
  found: boolean;
  /** Runs under the process supervisor: its sha may change at a handoff. */
  supervised?: boolean;
  healthy: boolean;
  instanceId: string;
  server: CollectedChildStatus;
  sha?: string;
  ui: CollectedChildStatus;
}

interface InstanceSelector {
  baseDir?: string;
  instanceId?: string;
  instanceName?: string;
  serverPort?: number;
  uiPort?: number;
}

export interface StartOptions extends InstanceSelector {
  /** The server said that its start moved on (`service run` only). */
  onStartProgress?: (limitMs: number | undefined, at?: StartStep) => void;
  /** Aborted when whoever started it ends (`service run` only). */
  ends?: AbortSignal;
  /** A new version that an update tries: it may show that it doesn't start. */
  onTrial?: boolean;
  /** Told of each start of the server that failed (`service run` only). */
  onFailedStart?: (failed: StartRecord) => void;
  safeMode?: boolean;
  /** Extra pairing-trust origins merged into ALLOWED_ORIGINS (#1672). */
  allowedOrigins?: string[];
  build?: boolean;
  /**
   * Development mode (`--watch`): the server runs under `tsx watch` from
   * source and the UI is the Vite dev server proxying to it. Builds nothing.
   */
  watch?: boolean;
  /**
   * Explicit consent-listener port (station#3677). Default: serverPort + 3,
   * the same derivation the runtime uses — validated and collision-checked
   * either way.
   */
  consentPort?: number;
  // Force a restart of an already-running instance (stop + start, reusing the
  // existing build). Distinct from `build`, which forces a rebuild.
  force?: boolean;
  // Proceed even when another live instance already owns this home. The
  // default is to REFUSE a genuinely-new start on a shared home: the stores
  // are not multi-writer safe (station#2252, by decision), so same-home is
  // silent data loss, and #2955's warning proved warnings get scrolled past.
  /** Nobody named a port, and the home isn't the usual one: take free ones. */
  chooseFreePorts?: boolean;
  intent?: StopIntent;
  rotateLogOnRestart?: boolean;
  homeSource?: LifecycleHomeSource;
  host?: string;
  logFile?: string;
  lifecycleJournal?: string;
  readinessFile?: string;
  /** Present only for `station service run`, never ordinary `station start`. */
  supervisorPid?: number;
  /** With `supervisorPid`: whether another Station uses the home; it knows its own entry. */
  homeIsTaken?: () => boolean;
  /**
   * With `supervisorPid`: that launcher's own process start fingerprint,
   * resolved by the launcher on its own-process budget and asked for only
   * when the server starts directly (a supervisor does not use it). Null when
   * it could not be read.
   */
  supervisorBirth?: () => string | null;
  /** Captures cleanup authority before readiness, without reloading shared state. */
  onSpawned?: (generation: InstanceStateRecord) => void;
}

export interface BuildOptions extends InstanceSelector {}

export interface StopOptions extends InstanceSelector {
  /** Supervisor-owned spawn identity; null means this supervisor spawned nothing. */
  generation?: InstanceStateRecord | null;
  intent?: StopIntent;
  /**
   * The home whose lifecycle state to search when `baseDir` does not narrow
   * the match (#2675): a prebuilt archive keeps records in that home's
   * Station root. Defaults to `baseDir`, else the home a bare command
   * targets. A source checkout ignores it.
   */
  stateHome?: string;
  /** The Station doesn't answer, not even the second time, and is ended now. */
  onSilent?: () => void;
}

export interface CleanOptions extends InstanceSelector {
  actionLabel?: string;
  allowDefaultHomeClean?: boolean;
  force?: boolean;
  homeSource?: LifecycleHomeSource;
  projectHome?: string;
}

interface HomeCommandOptions extends InstanceSelector {
  homeSource?: LifecycleHomeSource;
  projectHome?: string;
  json?: boolean;
}

/** station#1913: `station home reset --confirm`. */
export interface HomeResetOptions extends HomeCommandOptions {
  /**
   * Explicit acknowledgement, following the `--allow-default-home-clean` /
   * `--force` confirmation precedent this file already establishes for
   * `clean`: no interactive prompt, an all-or-nothing flag the caller must
   * pass on purpose. Required before any archive: `homeReset` throws when
   * this is unset and it is actually about to move `projectHome` aside.
   * The one exception is the `ifIncompatible` no-op path -- when the home
   * already satisfies the current schema gate, `homeReset` returns early
   * (nothing archived) before ever checking `confirm`, so a scripted caller
   * that always passes `--if-incompatible` does not need `--confirm` on the
   * common, already-compatible runs; it is only required on the run that
   * actually archives.
   */
  confirm?: boolean;
  /**
   * Skip archiving (and report a no-op) when the home already satisfies the
   * current schema gate. Lets a deploy call this on every run without
   * destroying an already-migrated home's plugins/history.
   */
  ifIncompatible?: boolean;
}

export interface HomeResetResult {
  archived: boolean;
  archivePath?: string;
  projectHome: string;
}

export interface HomeBackupOptions extends HomeCommandOptions {
  outputDir?: string;
  /** For tests: whether a drive can keep others out. */
  keepsRights?: (path: string) => boolean;
}

export interface HomeRestoreOptions extends HomeCommandOptions {
  backupDir: string;
  confirm?: boolean;
}

function parsePidList(raw: string): Array<number | null> {
  return raw
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((value) => {
      const parsed = Number.parseInt(value, 10);
      return Number.isFinite(parsed) ? parsed : null;
    });
}

/**
 * Checks whether a PID still represents an executing process. `kill(pid, 0)`
 * intentionally succeeds for an unreaped zombie, so POSIX hosts need the
 * process state check as a second step before using that result for a drain.
 */
export function isProcessAlive(pid: number | null | undefined): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }

  if (process.platform === 'win32') return true;
  try {
    const state = execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    }).trim();
    return !state.startsWith('Z');
  } catch {
    // Keep signal-0 behavior when ps is absent or its process lookup fails.
    return true;
  }
}

function getInstanceServicePorts(
  record: Pick<InstanceStateRecord, 'serverPort' | 'uiPort' | 'consentPort'>,
): number[] {
  return [
    record.serverPort,
    record.serverPort + 2,
    record.consentPort ?? record.serverPort + 3,
    record.uiPort,
  ];
}

/**
 * A record is running only while a PID it recorded is alive. A listener on one
 * of its ports proves nothing: the port may belong to a sibling Station whose
 * band overlaps this record's (#3253), and counting it kept a failed start's
 * record alive indefinitely and pointed `stop` at the sibling.
 */
function isInstanceRunning(record: InstanceStateRecord): boolean {
  return isProcessAlive(record.serverPid) || isProcessAlive(record.uiPid);
}

/**
 * Whether the record's core server is still running: its recorded pid is
 * alive and, when the start captured a fingerprint, still the same process
 * (a reused pid is not this server). For a supervised record the pid is the
 * supervisor's, which owns the core while it lives. An identity that cannot
 * be read counts as alive: only a proven absence may restart an instance.
 *
 * `isInstanceRunning` keeps its either-pid rule for `stop` and reclaim, so a
 * half-dead instance stays stoppable; `start` asks this one before it reports
 * an instance as already running (#4002).
 */
function isInstanceServerAlive(record: InstanceStateRecord): boolean {
  if (!isProcessAlive(record.serverPid)) return false;
  if (!record.serverFingerprint || !record.serverPid) return true;
  const actual = inspectProcessFingerprint(record.serverPid);
  return (
    !actual || fingerprintMatchesRecorded(actual, record.serverFingerprint)
  );
}

function notifyBuildUpdated(serverPort: number): void {
  try {
    execSync(
      `curl -s -X POST http://localhost:${serverPort}/api/system/build-updated`,
      { stdio: 'ignore', timeout: 3000, windowsHide: true },
    );
  } catch {}
}

function removeStateRecord(
  record: InstanceStateRecord,
  preserveReplacement = false,
): void {
  if (record.priorPidFile) {
    rmSync(record.statePath, { force: true });
    return;
  }
  if (!record.stateIdentity || record.stateContent === undefined) {
    throw new Error(
      `Refusing to remove unverified instance state: ${record.statePath}`,
    );
  }

  const release = acquireFileMutationLock(`${record.statePath}.mutation`);
  let fd: number | undefined;
  let nativeFile: ReturnType<typeof openWindowsPrivateFile> | undefined;
  let quarantine: string | undefined;
  try {
    const currentRecord = readInstanceStateFile(record.statePath);
    const currentIdentity = currentRecord.stateIdentity;
    if (
      !currentIdentity ||
      currentIdentity.dev !== record.stateIdentity.dev ||
      currentIdentity.ino !== record.stateIdentity.ino ||
      currentRecord.stateContent !== record.stateContent
    ) {
      if (preserveReplacement) return;
      throw new Error(
        `Instance state changed before removal: ${record.statePath}`,
      );
    }
    quarantine = `${record.statePath}.quarantine-${process.pid}-${randomUUID()}`;
    renameSync(record.statePath, quarantine);
    if (process.platform === 'win32') {
      nativeFile = openWindowsPrivateFile(quarantine, 'read', true);
      fd = nativeFile.fileDescriptor();
    } else {
      fd = openSync(
        quarantine,
        fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0),
      );
    }
    const moved = fstatSync(fd);
    if (
      moved.dev !== record.stateIdentity.dev ||
      moved.ino !== record.stateIdentity.ino ||
      readFileSync(fd, 'utf8') !== record.stateContent
    ) {
      throw new Error(
        `Instance state was replaced during removal: ${record.statePath}`,
      );
    }
    unlinkSync(quarantine);
    quarantine = undefined;
    syncInstanceStateDirectory(dirname(record.statePath));
  } catch (error) {
    if (quarantine && !existsSync(record.statePath) && existsSync(quarantine)) {
      renameSync(quarantine, record.statePath);
      syncInstanceStateDirectory(dirname(record.statePath));
    }
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  } finally {
    if (nativeFile) nativeFile.close();
    else if (fd !== undefined) closeSync(fd);
    release();
  }
}

function readPriorPidInstanceState(
  pidFile: string | null,
): InstanceStateRecord | null {
  if (pidFile === null || !existsSync(pidFile)) return null;

  const [serverPid, uiPid] = parsePidList(readFileSync(pidFile, 'utf-8'));
  const record: InstanceStateRecord = {
    instanceId: DEFAULT_INSTANCE_ID,
    serverPid,
    uiPid,
    serverPort: DEFAULT_SERVER_PORT,
    consentPort: DEFAULT_SERVER_PORT + 3,
    uiPort: DEFAULT_UI_PORT,
    baseDir: DEFAULT_PROJECT_HOME,
    build: null,
    homeSource: 'default',
    host: '0.0.0.0',
    startedAt: new Date(0).toISOString(),
    cwd: CWD,
    statePath: pidFile,
    priorPidFile: true,
  };

  if (!isInstanceRunning(record)) {
    removeStateRecord(record);
    return null;
  }

  return record;
}

function validateInstanceStateDirectory(directory: string): void {
  if (process.platform === 'win32') {
    assertWindowsPrivateDirectory(directory);
  }
  const info = lstatSync(directory);
  // POSIX permission bits are meaningless on Windows: `mkdirSync({mode:0o700})`
  // does not set them and `lstat().mode` is synthetic, so this check would
  // always throw and `station start` could never run on Windows. Windows ACLs
  // (owner-scoped user profile) are the real gate there. The uid clause above
  // is already win32-guarded (no `process.getuid`); mirror that for the mode.
  const enforcePosixMode = process.platform !== 'win32';
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    (typeof process.getuid === 'function' && info.uid !== process.getuid()) ||
    (enforcePosixMode && (info.mode & 0o777) !== 0o700)
  ) {
    throw new Error(
      `Unsafe Station instance-state directory (expected owned mode 0700): ${directory}`,
    );
  }
}

function ensureInstanceStateDirectory(directory: string): void {
  if (process.platform !== 'win32') {
    mkdirSync(directory, { mode: 0o700, recursive: true });
  } else if (!existsSync(directory)) {
    // Service readiness can observe the directory immediately. Give the leaf
    // its final DACL at creation, before any other process can open it.
    mkdirSync(dirname(directory), { recursive: true });
    verifyWindowsPrivateTree(directory, true);
  }
  validateInstanceStateDirectory(directory);
}

function syncInstanceStateDirectory(directory: string): void {
  // Windows does not permit fsync on a directory handle (throws EPERM) and does
  // not need this POSIX directory-entry durability flush. Skip it there.
  if (process.platform === 'win32') return;
  const fd = openSync(directory, fsConstants.O_RDONLY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function readInstanceStateFile(path: string): InstanceStateRecord {
  validateInstanceStateDirectory(dirname(path));
  let fd: number | undefined;
  let nativeFile: ReturnType<typeof openWindowsPrivateFile> | undefined;
  try {
    if (process.platform === 'win32') {
      nativeFile = openWindowsPrivateFile(path, 'read', true);
      fd = nativeFile.fileDescriptor();
    } else {
      fd = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
    }
    const info = fstatSync(fd);
    if (
      !info.isFile() ||
      (typeof process.getuid === 'function' && info.uid !== process.getuid()) ||
      // POSIX-only: Windows mode bits are synthetic (see validateInstanceState-
      // Directory). ACLs on the owner-scoped profile are the real gate there.
      (process.platform !== 'win32' && (info.mode & 0o777) !== 0o600)
    ) {
      throw new Error(
        `Unsafe Station instance-state file (expected owned mode 0600): ${path}`,
      );
    }
    const stateContent = nativeFile
      ? nativeFile.read(2 ** 31 - 1).toString('utf8')
      : readFileSync(fd, 'utf-8');
    const parsed = JSON.parse(stateContent) as Partial<InstanceStateRecord>;
    const instanceId = parsed.instanceId;
    if (!instanceId || typeof instanceId !== 'string') {
      throw new Error(`Invalid Station instance-state record: ${path}`);
    }

    return {
      instanceId,
      bootId: parsed.bootId,
      serverPid: parsed.serverPid ?? null,
      serverFingerprint: parsed.serverFingerprint,
      uiPid: parsed.uiPid ?? null,
      uiFingerprint: parsed.uiFingerprint,
      serverPort: parsed.serverPort ?? DEFAULT_SERVER_PORT,
      consentPort:
        parsed.consentPort ?? (parsed.serverPort ?? DEFAULT_SERVER_PORT) + 3,
      uiPort: parsed.uiPort ?? DEFAULT_UI_PORT,
      baseDir: normalizeHomePath(parsed.baseDir || DEFAULT_PROJECT_HOME),
      build: validateBuildManifest(parsed.build),
      homeSource: parsed.homeSource || 'default',
      host: normalizeLifecycleHost(parsed.host),
      startedAt: parsed.startedAt || new Date(0).toISOString(),
      cwd: parsed.cwd || CWD,
      lifecycleJournal: parsed.lifecycleJournal,
      logFile: parsed.logFile,
      readinessFile: parsed.readinessFile,
      hostedProbeAuthority: readHostedProbeAuthority(
        parsed.hostedProbeAuthority,
        path,
      ),
      ...(parsed.supervised === true ? { supervised: true } : {}),
      statePath: path,
      stateIdentity: { dev: info.dev, ino: info.ino },
      stateContent,
    };
  } finally {
    if (nativeFile) nativeFile.close();
    else if (fd !== undefined) closeSync(fd);
  }
}

function readHostedProbeAuthority(
  value: unknown,
  statePath: string,
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new Error(
      `Invalid hosted probe authority in instance state: ${statePath}`,
    );
  }
  try {
    const canonical = canonicalTenantAuthority(value);
    if (canonical === value) return value;
  } catch {
    // Fall through to the uniform state-record error below.
  }
  throw new Error(
    `Invalid hosted probe authority in instance state: ${statePath}`,
  );
}

/**
 * Liveness for a record this process could not interpret, derived ONLY from
 * raw pids and ports. Nothing here may route through `normalizeHomePath`:
 * the whole point is to judge a record whose recorded home the current
 * admission guard rejects, which is exactly the record that cannot be
 * normalized. Liveness never needed the home in the first place --
 * `isInstanceRunning` reads pids and ports too -- so admitting the home
 * before establishing death was gratuitous ordering.
 *
 * Fails CLOSED: anything that leaves death unproven returns `false`, so an
 * ambiguous or concurrently-rewritten record is never reclaimed.
 */
function unreadableStateRecordIsDead(path: string): boolean {
  try {
    const parsed = JSON.parse(
      readFileSync(path, 'utf-8'),
    ) as Partial<InstanceStateRecord>;
    const serverPort = parsed.serverPort ?? DEFAULT_SERVER_PORT;
    return !(
      isProcessAlive(parsed.serverPid ?? null) ||
      isProcessAlive(parsed.uiPid ?? null) ||
      findListeningPidsForPorts([
        serverPort,
        serverPort + 2,
        parsed.consentPort ?? serverPort + 3,
        parsed.uiPort ?? DEFAULT_UI_PORT,
      ]).length > 0
    );
  } catch {
    return false;
  }
}

/**
 * Reclaims a provably dead record that `readInstanceStateFile` refused. Takes
 * the same mutation lock as `removeStateRecord` and re-proves death under it,
 * so a record that comes back to life between the first check and the removal
 * is left alone.
 */
function discardUnreadableStateRecord(path: string): void {
  const release = acquireFileMutationLock(`${path}.mutation`);
  try {
    if (!unreadableStateRecordIsDead(path)) return;
    rmSync(path, { force: true });
  } finally {
    release();
  }
}

/**
 * Lists live instances, reclaiming the state records of dead ones.
 *
 * `reclaimStale: false` makes this a pure read (station#2745). Reclaiming a
 * record calls `removeStateRecord`, which takes a SYNCHRONOUS file-mutation
 * lock — once per stale record. That is correct for a lifecycle command, and
 * wrong for anything whose job is to report on the host: the diagnostics
 * bundle reaches this through `collectDoctorReport`, so hitting the endpoint
 * you use to investigate a freeze could block the event loop it is reporting
 * on. A reader still excludes stale records from its results; it just does not
 * delete them. The next lifecycle command reclaims them.
 */
function listRunningInstances(
  options: {
    reclaimStale?: boolean;
    /**
     * The home the command resolved. A prebuilt archive keeps its records in
     * that home's Station root (#2675); a source checkout ignores it.
     */
    projectHome?: string;
  } = {},
): InstanceStateRecord[] {
  const reclaimStale = options.reclaimStale ?? true;
  const records: InstanceStateRecord[] = [];
  const { instanceStateDir, pidFile } = resolveLifecycleState(
    options.projectHome,
  );

  if (existsSync(instanceStateDir)) {
    validateInstanceStateDirectory(instanceStateDir);
    for (const entry of readdirSync(instanceStateDir)) {
      if (!entry.endsWith('.json')) continue;
      const path = join(instanceStateDir, entry);
      let record: InstanceStateRecord;
      try {
        record = readInstanceStateFile(path);
      } catch (error) {
        // A record written by an older release can pin a path that a guard
        // has since tightened -- `baseDir` set to the shared root is the
        // known case. Reading it threw BEFORE the liveness check below, so
        // the reclaim that exists to clear exactly this record could never
        // run, and one dead file wedged `start`, `stop`, `status`, and
        // `service run` at once with no self-recovery. Prove death from the
        // raw pids and ports instead, then reclaim it. A live or unprovable
        // owner still surfaces the error rather than being deleted or
        // silently skipped.
        //
        // Scoped deliberately to the home-admission rejection. Every other
        // way this read fails -- permissive or symlinked state, a
        // non-canonical hosted probe authority, unparseable JSON -- is a
        // fail-closed refusal about the record's own integrity, and
        // reclaiming those would convert a deliberate refusal into a silent
        // delete.
        const admissionRejected =
          (error as NodeJS.ErrnoException | undefined)?.code ===
          'STATION_RUNTIME_HOME_REJECTED';
        if (
          admissionRejected &&
          reclaimStale &&
          unreadableStateRecordIsDead(path)
        ) {
          discardUnreadableStateRecord(path);
          continue;
        }
        throw error;
      }
      if (!isInstanceRunning(record)) {
        if (reclaimStale) removeStateRecord(record);
        continue;
      }
      records.push(record);
    }
  }

  const hasDefaultRecord = records.some(
    (record) => record.instanceId === DEFAULT_INSTANCE_ID,
  );
  const priorPidRecord = readPriorPidInstanceState(pidFile);
  if (priorPidRecord && !hasDefaultRecord) {
    records.push(priorPidRecord);
  } else if (priorPidRecord && hasDefaultRecord && reclaimStale) {
    removeStateRecord(priorPidRecord);
  }

  return records.sort((left, right) =>
    left.startedAt.localeCompare(right.startedAt),
  );
}

function normalizeSelector(
  selector: InstanceSelector = {},
): Required<Pick<InstanceSelector, never>> & InstanceSelector {
  return {
    ...selector,
    baseDir: selector.baseDir ? normalizeHomePath(selector.baseDir) : undefined,
    instanceId:
      selector.instanceId ||
      (selector.instanceName
        ? normalizeInstanceName(selector.instanceName)
        : undefined),
  };
}

function matchesSelector(
  record: InstanceStateRecord,
  selector: InstanceSelector,
): boolean {
  if (selector.instanceId && record.instanceId !== selector.instanceId) {
    return false;
  }
  if (selector.baseDir && record.baseDir !== selector.baseDir) {
    return false;
  }
  if (
    selector.serverPort !== undefined &&
    record.serverPort !== selector.serverPort
  ) {
    return false;
  }
  if (selector.uiPort !== undefined && record.uiPort !== selector.uiPort) {
    return false;
  }
  return true;
}

function describeInstance(record: InstanceStateRecord): string {
  return `${record.instanceId} — server ${record.serverPort}, ui ${record.uiPort}, home ${record.baseDir}`;
}

/** Resolve the PIDs currently owning one or more listening ports. */
export function findListeningPidsForPorts(ports: number[]): number[] {
  const results = new Set<number>();

  for (const port of ports) {
    try {
      const output = execSync(`lsof -nP -iTCP:${port} -sTCP:LISTEN -t`, {
        stdio: ['ignore', 'pipe', 'ignore'],
        encoding: 'utf-8',
        windowsHide: true,
      });
      for (const line of output.split('\n')) {
        const value = Number.parseInt(line.trim(), 10);
        if (Number.isFinite(value)) {
          results.add(value);
        }
      }
    } catch {
      // No listener on this port, or lsof unavailable.
    }
  }

  return [...results];
}

export function isInstanceFullyStopped(record: InstanceStateRecord): boolean {
  // Recorded PIDs only. Whoever else listens on the instance's ports is not
  // provably this instance, so it neither blocks nor is the target of a stop.
  return !isInstanceRunning(record);
}

function waitForInstanceShutdown(
  record: InstanceStateRecord,
  timeoutMs = 15_000,
): boolean {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isInstanceFullyStopped(record)) {
      return true;
    }
    sleepSync(200);
  }
  return isInstanceFullyStopped(record);
}

/** A command an operator can run to see what a PID is on this host. */
function processCheckCommand(pid: number): string {
  return process.platform === 'win32'
    ? `tasklist /V /FI "PID eq ${pid}"`
    : `ps -p ${pid} -o command=`;
}

/**
 * The budget for stopping a supervisor that answers: the request and the
 * signal after it. `station service run` force-exits 60 seconds into its own
 * shutdown (SERVICE_SHUTDOWN_DEADLINE_MS). At worst, a stop takes of that:
 *
 *    5 s  the first question, unanswered (SUPERVISOR_SILENCE_MS)
 *   40 s  this budget, for one that answers the second and then hangs
 *    5 s  `killProcessTree` of the supervisor
 *    5 s  `killProcessTree` of the UI process
 *    1 s  the last look whether all of it is gone
 *
 * 56 seconds, and a moment to read the processes' identities. So none of
 * these can be raised without lowering another.
 */
const SUPERVISOR_STOP_BUDGET_MS = 40_000;
/**
 * The control-channel request's share: the supervisor's stop drain cap (30s,
 * voice calls included) and kill grace (5s), with a second of margin. Longer
 * than `killProcessTree`'s 5s, which would cut a draining core off.
 */
const SUPERVISOR_STOP_REQUEST_MS = 36_000;
/**
 * When the last look at a supervised `stopRecord` ends, unless the steps
 * before it (SUPERVISOR_STOP_BUDGET_MS) took longer: then it has a second.
 */
const SUPERVISED_STOP_TOTAL_MS = 55_000;

/** The supervisor bundles that can reach a record's supervisor, newest first. */
function supervisorBundlesFor(record: InstanceStateRecord): string[] {
  const relative = join(
    resolveBuildPaths(record.instanceId).server,
    SUPERVISOR_BUNDLE_FILENAME,
  );
  return [...new Set([join(CWD, relative), join(record.cwd, relative)])];
}

function supervisorTarget(record: InstanceStateRecord) {
  return {
    bundles: supervisorBundlesFor(record),
    home: record.baseDir,
    instanceId: record.instanceId,
  };
}

/** How long it may take to say its first word when it is asked once more. */
const SUPERVISOR_SECOND_ANSWER_MS = 10_000;
/** What the first question may cost one that answers only the second. */
const SUPERVISOR_SILENCE_MS = 5_000;

function waitForProcessExit(pid: number, timeoutMs: number): boolean {
  const deadline = Date.now() + timeoutMs;
  while (isProcessAlive(pid)) {
    if (Date.now() >= deadline) return false;
    sleepSync(200);
  }
  return true;
}

/**
 * Stops a supervised instance's supervisor, which drains its core server and
 * exits. The `stop` request over the control channel first; when nothing
 * answers there, a signal. On POSIX SIGTERM is the same graceful stop. On
 * Windows a signal ends the process outright, and its core dies with it
 * (Node's job object), so the tree kill there loses only the drain.
 *
 * One that accepts the request and says nothing for 5 seconds may be busy, so
 * it is asked once more and then has all the time that one asked now has.
 * One that is silent again would not act on a signal either: it is ended,
 * and nobody waits for a drain that doesn't happen.
 */
function stopSupervisor(
  record: InstanceStateRecord,
  pid: number,
  onSilent?: () => void,
): void {
  const began = Date.now();
  let deadline = began + SUPERVISOR_STOP_BUDGET_MS;
  const remaining = () => Math.max(0, deadline - Date.now());
  const target = supervisorTarget(record);
  let asked = requestSupervisorSync(target, 'stop', SUPERVISOR_STOP_REQUEST_MS);
  if (asked.status === 'silent') {
    console.error("Station doesn't answer yet. Asking once more.");
    // From the beginning, not from now: however long it takes a busy computer
    // to ask, the whole stop stays inside the sum above.
    deadline = began + SUPERVISOR_SILENCE_MS + SUPERVISOR_STOP_BUDGET_MS;
    asked = requestSupervisorSync(
      target,
      'stop',
      Math.max(1_000, Math.min(SUPERVISOR_STOP_REQUEST_MS, remaining())),
      SUPERVISOR_SECOND_ANSWER_MS,
    );
    if (asked.status === 'silent') {
      console.error(
        `Station doesn't answer, ending it (${record.instanceId}, pid ${pid}).`,
      );
      onSilent?.();
      killProcessTree(pid);
      return;
    }
  }
  if (asked.status === 'ok' && waitForProcessExit(pid, remaining())) return;
  console.error(
    asked.status === 'ok'
      ? `The supervisor of ${record.instanceId} accepted the stop but is still running; signalling pid ${pid}.`
      : `The supervisor of ${record.instanceId} did not take a stop request (${asked.detail}); signalling pid ${pid}.`,
  );
  if (process.platform !== 'win32') {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // Already gone.
    }
    if (waitForProcessExit(pid, remaining())) return;
  }
  killProcessTree(pid);
}

function stopRecord(
  record: InstanceStateRecord,
  announce = true,
  intent: StopIntent = 'operator_stop',
  generationOnly = false,
  onSilent?: () => void,
): void {
  const operationId = randomUUID();
  const operationStartedAt = new Date();
  // The whole stop of a supervised instance, supervisor, UI listener and the
  // final check together, stays inside `station service run`'s 60-second
  // shutdown deadline (SERVICE_SHUTDOWN_DEADLINE_MS).
  const supervisedStopDeadline = record.supervised
    ? Date.now() + SUPERVISED_STOP_TOTAL_MS
    : null;
  const appendStopResult = (
    result: 'completed' | 'already_absent' | 'failed',
  ) => {
    if (
      record.lifecycleJournal &&
      record.bootId &&
      record.build?.sha &&
      record.serverPid
    ) {
      appendLifecycleEvent(record.lifecycleJournal, {
        instanceId: record.instanceId,
        sha: record.build.sha,
        bootId: record.bootId,
        pid: record.serverPid,
        type: 'stop_result',
        operationId,
        result,
        sender: 'unknown',
        timestamp: new Date().toISOString(),
      });
    }
  };
  if (
    record.lifecycleJournal &&
    record.bootId &&
    record.build?.sha &&
    record.serverPid
  ) {
    appendLifecycleEvent(record.lifecycleJournal, {
      instanceId: record.instanceId,
      sha: record.build.sha,
      bootId: record.bootId,
      pid: record.serverPid,
      type: 'stop_intent',
      intent,
      operationId,
      expiresAt: new Date(operationStartedAt.getTime() + 30_000).toISOString(),
      sender: 'unknown',
      timestamp: new Date().toISOString(),
    });
  }
  const pids = new Set(
    [record.serverPid, record.uiPid].filter(
      (value): value is number => value != null,
    ),
  );
  const managed = generationOnly || Boolean(record.lifecycleJournal);
  if (managed) {
    const identities = [
      [record.serverPid, record.serverFingerprint, 'server'],
      [record.uiPid, record.uiFingerprint, 'ui'],
    ] as const;
    let anyAlive = false;
    const unverifiable: Array<{
      label: string;
      pid: number;
      unrecorded: boolean;
    }> = [];
    for (const [pid, expected, label] of identities) {
      if (!pid) continue;
      // Liveness is decided by `isProcessAlive` (signal-0 + a zombie check),
      // never by whether the fingerprint probe returned something: the probe
      // has more ways to come back null than "the process is gone" — an
      // unreadable /proc, a `ps` without a `command=` column (busybox), or a
      // missing boot id. Reading a null fingerprint as absence made `station
      // stop` delete a running instance's state record (#2332 item 2).
      if (!isProcessAlive(pid)) continue;
      anyAlive = true;
      const actual = inspectProcessFingerprint(pid);
      if (!actual) {
        // Alive, but its identity could not be confirmed. Fail safe: do not
        // claim absence and do not sign off on a match either — keep the
        // record and refuse the stop instead of guessing.
        //
        // Accepted residual: a recorded pid now reused by an UNRELATED
        // process with an unreadable identity also lands here. The old code
        // forgot the record in that case, which was right for reuse and
        // wrong for a live Station; this refuses both and names the way out
        // (check the pid, then remove the state file), since only the
        // operator can tell them apart.
        unverifiable.push({ label, pid, unrecorded: false });
        continue;
      }
      if (!expected) {
        // A record without a fingerprint (one whose start could not capture
        // it) has nothing to match: unverified, not a proven mismatch.
        unverifiable.push({ label, pid, unrecorded: true });
        continue;
      }
      if (!fingerprintMatchesRecorded(actual, expected)) {
        appendStopResult('failed');
        throw new Error(
          `Refusing to signal ${label} PID ${pid}: process fingerprint mismatch`,
        );
      }
    }
    if (!anyAlive) {
      appendStopResult('already_absent');
      if (record.serverPid) {
        const activeApiBase = activeLocalApiBase(
          record.host,
          record.serverPort,
        );
        if (activeApiBase) {
          removeOwnedActiveLocalStation(
            { apiBase: activeApiBase, ownerPid: record.serverPid },
            record.baseDir,
          );
        }
      }
      removeStateRecord(record, generationOnly);
      // The process is already gone, but its registry entry may not be — a
      // crash or kill -9 never runs the success-path unregister, and nothing
      // else reaps these entries. The pid identity + ownership checks inside
      // make this safe against a newer same-id start (review HIGH: a leaked
      // entry plus pid reuse can permanently block `station home
      // backup|restore`, with no id in the refusal and no stop to clear it).
      unregisterStopFromHomeRegistry(
        record.instanceId,
        record.baseDir,
        record.serverPid,
      );
      return;
    }
    if (unverifiable.length > 0) {
      appendStopResult('failed');
      // Every unverified process is named, so the operator checks the right
      // ones; none was signalled.
      const several = unverifiable.length > 1;
      throw new Error(
        [
          `Refusing to stop Station instance ${record.instanceId}: ${unverifiable
            .map(
              (entry) =>
                `its ${entry.label} PID ${entry.pid} is running, but its identity could not be verified (${entry.unrecorded ? 'its start recorded no fingerprint to check it against' : 'unreadable /proc, unsupported ps output, a missing boot id, or a failed Windows PowerShell probe'})`,
            )
            .join(
              '; ',
            )}, so ${several ? 'none was' : 'it was not'} signalled and the recorded state was kept.`,
          `Check what ${unverifiable.map((entry) => `PID ${entry.pid}`).join(' and ')} ${several ? 'are' : 'is'} (for example ${unverifiable.map((entry) => `\`${processCheckCommand(entry.pid)}\``).join(', ')}).`,
          `If ${several ? 'they are' : 'it is'} this Station, stop ${several ? 'them' : 'it'} with your OS tools and run \`station stop\` again.`,
          `If ${several ? 'every one is an unrelated process' : 'it is an unrelated process'} that reused the PID, do not signal it; remove ${record.statePath} to forget this instance.`,
        ].join(' '),
      );
    }
  }
  for (const pid of pids) {
    const expected =
      pid === record.serverPid
        ? record.serverFingerprint
        : record.uiFingerprint;
    if (!managed) {
      // Unmanaged records carry the same start-time fingerprint when it could
      // be captured. A recorded PID that is alive but no longer matches it was
      // reused by an unrelated process (possibly a sibling Station, #3253), so
      // it is not signalled. Only a record that never captured a fingerprint
      // (a legacy record, or an unreadable `ps`) falls back to trusting the
      // PID alone: an accepted residual, never extended to port ownership.
      if (expected && isProcessAlive(pid)) {
        const actual = inspectProcessFingerprint(pid);
        if (!actual) {
          // Unread is not reused: the process may be this Station's, alive,
          // so forgetting the record would orphan it. Keep it and name the
          // ways forward that never drop a live instance.
          throw new Error(
            [
              `Refusing to signal PID ${pid}: it is running, but its identity could not be read to confirm it is the process recorded for Station instance ${record.instanceId}, so it was not signalled and the recorded state was kept.`,
              'Run `station stop` again.',
              `If it still cannot be read, check what PID ${pid} is (for example \`${processCheckCommand(pid)}\`); if it is this Station, end it with your OS tools, then run \`station stop\` again.`,
            ].join(' '),
          );
        }
        if (!fingerprintMatchesRecorded(actual, expected)) {
          throw new Error(
            `Refusing to signal PID ${pid}: it no longer matches the process recorded for Station instance ${record.instanceId}. The recorded state was kept; remove ${record.statePath} to forget this instance.`,
          );
        }
      }
    } else {
      if (!isProcessAlive(pid)) continue;
      const actual = inspectProcessFingerprint(pid);
      if (!actual) {
        appendStopResult('failed');
        throw new Error(
          `Refusing to signal PID ${pid}: process is running but its identity could not be verified`,
        );
      }
      if (!expected || !fingerprintMatchesRecorded(actual, expected)) {
        appendStopResult('failed');
        throw new Error(
          `Refusing to signal PID ${pid}: process fingerprint changed before signal`,
        );
      }
    }
    if (record.supervised && pid === record.serverPid) {
      stopSupervisor(record, pid, onSilent);
      continue;
    }
    killProcessTree(pid);
  }
  const shutdownWaitMs =
    supervisedStopDeadline === null
      ? managed
        ? 15_000
        : 5_000
      : Math.max(1_000, supervisedStopDeadline - Date.now());
  if (!waitForInstanceShutdown(record, shutdownWaitMs)) {
    appendStopResult('failed');
    // Report which recorded process is still holding the instance open
    // (station#1846). Port listeners are not reported: a port owner that is
    // not a recorded PID is not provably this instance.
    const alivePids = [...pids].filter((pid) => isProcessAlive(pid));
    throw new Error(
      [
        `Failed to stop Station instance ${record.instanceId}.`,
        alivePids.length > 0
          ? `Tracked processes still running: ${alivePids.join(', ')}`
          : 'Shutdown did not converge within the wait window (processes re-checked clean afterward — teardown race).',
      ].join('\n'),
    );
  }
  appendStopResult('completed');
  if (record.serverPid) {
    const activeApiBase = activeLocalApiBase(record.host, record.serverPort);
    if (activeApiBase) {
      removeOwnedActiveLocalStation(
        { apiBase: activeApiBase, ownerPid: record.serverPid },
        record.baseDir,
      );
    }
  }
  removeStateRecord(record, generationOnly);
  unregisterStopFromHomeRegistry(
    record.instanceId,
    record.baseDir,
    record.serverPid,
  );
  // A --temp-home instance is ephemeral; drop its per-instance build dirs too
  // so they don't accumulate. Persistent instances keep theirs for fast restarts.
  if (!generationOnly && record.homeSource === '--temp-home') {
    removeOwnedBuildOutputs(resolveBuildPaths(record.instanceId));
  }
  if (announce) {
    console.log('  ✓ Stopped');
  }
}

function ensureSingleMatch(
  matches: InstanceStateRecord[],
  action: string,
): InstanceStateRecord | null {
  if (matches.length === 0) return null;
  if (matches.length === 1) return matches[0];

  throw new Error(
    [
      `${action} matched multiple running Station instances in this checkout.`,
      'Use --instance, --base, --port, or --ui-port to disambiguate.',
      ...matches.map((record) => `  - ${describeInstance(record)}`),
    ].join('\n'),
  );
}

function writeInstanceState(record: InstanceStateRecord): void {
  const instanceStateDir = dirname(record.statePath);
  ensureInstanceStateDirectory(instanceStateDir);
  const release = acquireFileMutationLock(`${record.statePath}.mutation`);
  const serialized = JSON.stringify(
    {
      instanceId: record.instanceId,
      bootId: record.bootId,
      serverPid: record.serverPid,
      serverFingerprint: record.serverFingerprint,
      uiPid: record.uiPid,
      uiFingerprint: record.uiFingerprint,
      serverPort: record.serverPort,
      uiPort: record.uiPort,
      baseDir: record.baseDir,
      build: record.build,
      homeSource: record.homeSource,
      host: record.host,
      startedAt: record.startedAt,
      cwd: record.cwd,
      lifecycleJournal: record.lifecycleJournal,
      logFile: record.logFile,
      readinessFile: record.readinessFile,
      hostedProbeAuthority: record.hostedProbeAuthority,
      supervised: record.supervised,
    },
    null,
    2,
  );
  const temporary = join(
    instanceStateDir,
    `.instance-${process.pid}-${randomUUID()}.tmp`,
  );
  const backup = `${record.statePath}.prior-${process.pid}-${randomUUID()}`;
  let fd: number | undefined;
  let publishedFd: number | undefined;
  let nativeTemporary: ReturnType<typeof openWindowsPrivateFile> | undefined;
  let nativePublished: ReturnType<typeof openWindowsPrivateFile> | undefined;
  let temporaryIdentity: { dev: number; ino: number } | undefined;
  let publishedTemporary = false;
  try {
    if (existsSync(record.statePath)) {
      readInstanceStateFile(record.statePath);
      linkSync(record.statePath, backup);
    }
    if (process.platform === 'win32') {
      nativeTemporary = openWindowsPrivateFile(temporary, 'create', true);
      fd = nativeTemporary.fileDescriptor();
    } else {
      fd = openSync(
        temporary,
        fsConstants.O_WRONLY |
          fsConstants.O_CREAT |
          fsConstants.O_EXCL |
          (fsConstants.O_NOFOLLOW ?? 0),
        0o600,
      );
    }
    if (process.platform !== 'win32') fchmodSync(fd, 0o600);
    writeFileSync(fd, serialized, 'utf8');
    fsyncSync(fd);
    const temporaryInfo = fstatSync(fd);
    temporaryIdentity = { dev: temporaryInfo.dev, ino: temporaryInfo.ino };
    renameSync(temporary, record.statePath);
    publishedTemporary = true;
    syncInstanceStateDirectory(instanceStateDir);
    if (process.platform === 'win32') {
      nativePublished = openWindowsPrivateFile(record.statePath, 'read', true);
      publishedFd = nativePublished.fileDescriptor();
    } else {
      publishedFd = openSync(
        record.statePath,
        fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0),
      );
    }
    const publishedInfo = fstatSync(publishedFd);
    if (
      !publishedInfo.isFile() ||
      (typeof process.getuid === 'function' &&
        publishedInfo.uid !== process.getuid()) ||
      // POSIX-only: fchmod is a no-op on Windows and mode bits are synthetic.
      (process.platform !== 'win32' &&
        (publishedInfo.mode & 0o777) !== 0o600) ||
      publishedInfo.dev !== temporaryIdentity.dev ||
      publishedInfo.ino !== temporaryIdentity.ino ||
      readFileSync(publishedFd, 'utf8') !== serialized
    ) {
      throw new Error(
        `Failed to publish secure instance state: ${record.statePath}`,
      );
    }
    if (nativePublished) nativePublished.close();
    else closeSync(publishedFd);
    nativePublished = undefined;
    publishedFd = undefined;
    if (nativeTemporary) nativeTemporary.close();
    else closeSync(fd);
    nativeTemporary = undefined;
    fd = undefined;
    rmSync(backup, { force: true });
    syncInstanceStateDirectory(instanceStateDir);
    publishedTemporary = false;
    record.stateIdentity = temporaryIdentity;
    record.stateContent = serialized;
  } catch (error) {
    if (publishedTemporary && temporaryIdentity) {
      try {
        const current = lstatSync(record.statePath);
        if (
          current.dev === temporaryIdentity.dev &&
          current.ino === temporaryIdentity.ino
        ) {
          rmSync(record.statePath, { force: true });
        }
      } catch {}
    }
    if (existsSync(backup)) renameSync(backup, record.statePath);
    syncInstanceStateDirectory(instanceStateDir);
    throw error;
  } finally {
    if (nativePublished) nativePublished.close();
    else if (publishedFd !== undefined) closeSync(publishedFd);
    if (nativeTemporary) nativeTemporary.close();
    else if (fd !== undefined) closeSync(fd);
    rmSync(temporary, { force: true });
    release();
  }
  // The record supersedes a prior-format pid file (source checkouts only).
  const { pidFile } = resolveLifecycleState(record.baseDir);
  if (pidFile !== null) rmSync(pidFile, { force: true });
}

/**
 * ` --home=<path>`, quoted for the shell a user of this platform pastes it
 * into when the path needs it.
 *
 * POSIX: single quotes, with `'` escaped. Windows: double quotes (#2805).
 * cmd.exe keeps single quotes as literal characters, so a pasted
 * `--home='C:\...'` named a home that does not exist and `station stop`
 * found nothing to stop. Double quotes are quoting in both cmd.exe and
 * PowerShell, and a Windows path cannot contain `"`, so they need no
 * escaping. Both shells still expand `%VAR%` (cmd) or `$name` (PowerShell)
 * inside them; a path containing those needs editing by hand.
 */
export function homeFlag(
  projectHome: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (/^[\w./~:-]+$/.test(projectHome)) return ` --home=${projectHome}`;
  if (platform === 'win32') return ` --home="${projectHome}"`;
  return ` --home='${projectHome.replaceAll("'", "'\\''")}'`;
}

/**
 * The home selector a start banner prints beside `--instance`: nothing for the
 * default home, otherwise the home this start used. The Open line and the Stop
 * line both take it from here, so a command copied from either selects the same
 * Station.
 */
function renderHomeSelector(
  projectHome: string,
  homeSource: LifecycleHomeSource,
): string {
  return homeSource === 'default' ? '' : homeFlag(projectHome);
}

/** The stop command a start prints: same selectors as its open command. */
function renderStopCommand(
  instanceId: string,
  projectHome: string,
  homeSource: LifecycleHomeSource,
): string {
  return `station stop${renderHomeSelector(projectHome, homeSource)} --instance=${instanceId}`;
}

/**
 * How this home was chosen — the input that decided it, not a mood word.
 * `default` is the one that costs people data: it means nothing selected a
 * home, so the command is about to act on the operator's real `~/.station`
 * (station#4299).
 */
export function describeHomeSource(source: LifecycleHomeSource): string {
  switch (source) {
    case '--temp-home':
      return '--temp-home';
    case '--home':
      return '--home';
    case '--base':
      return '--base';
    case 'env':
      return 'STATION_HOME';
    case 'default':
      return 'default';
  }
}

/**
 * Name the home before acting on it. This used to fire only for
 * `--temp-home`, which announced the one case where the operator already knew
 * the home was disposable and stayed silent for the case that cost three
 * restarts against the real `~/.station` (station#4299).
 */
function announceHome(
  projectHome: string,
  source: LifecycleHomeSource,
  json = false,
): void {
  const message = `Station home: ${projectHome} (${describeHomeSource(source)})`;
  if (json) console.error(message);
  else console.log(message);
}

function resolveStartTarget(options: StartOptions) {
  const serverPort = options.serverPort ?? DEFAULT_SERVER_PORT;
  const uiPort = options.uiPort ?? DEFAULT_UI_PORT;
  const consentPort = options.consentPort ?? serverPort + 3;
  const homeTarget = resolveLifecycleHomeTarget({ baseDir: options.baseDir });
  const projectHome = homeTarget.projectHome;
  const homeSource = options.homeSource ?? homeTarget.source;
  const instanceId =
    options.instanceId ||
    resolveLifecycleInstanceId({
      instanceName: options.instanceName,
      projectHome,
      serverPort,
      uiPort,
    });

  return {
    serverPort,
    uiPort,
    consentPort,
    projectHome,
    homeSource,
    instanceId,
    statePath: getInstanceStatePath(instanceId, projectHome),
  };
}

function resolveCleanTarget(options: CleanOptions) {
  const homeTarget = resolveLifecycleHomeTarget({
    baseDir: options.projectHome ?? options.baseDir,
  });
  const projectHome = homeTarget.projectHome;
  const homeSource = options.homeSource ?? homeTarget.source;
  const serverPort = options.serverPort ?? DEFAULT_SERVER_PORT;
  const uiPort = options.uiPort ?? DEFAULT_UI_PORT;
  const instanceId =
    options.instanceId ||
    resolveLifecycleInstanceId({
      instanceName: options.instanceName,
      projectHome,
      serverPort,
      uiPort,
    });

  return {
    projectHome,
    homeSource,
    isDefaultHome: homeTarget.isDefaultHome,
    serverPort,
    uiPort,
    instanceId,
  };
}

function resolveHomeCommandTarget(options: HomeCommandOptions): string {
  const { projectHome, homeSource } = resolveCleanTarget(options);
  // Keep the target visible before acting, including when stdout is piped.
  announceHome(projectHome, homeSource, options.json);
  return projectHome;
}

export function isRunning(selector: StopOptions = {}): boolean {
  const normalizedSelector = normalizeSelector(selector);
  return listRunningInstances({
    projectHome: selector.stateHome ?? normalizedSelector.baseDir,
  }).some((record) => matchesSelector(record, normalizedSelector));
}

interface BuildPaths {
  server: string;
  ui: string;
  /**
   * True when these directories are not the instance's own: every instance
   * of a prebuilt archive serves the archive's one build. A shared build is
   * never removed, replaced or promoted over on an instance's behalf; see
   * removeOwnedBuildOutputs and promoteCandidateBuild.
   */
  shared?: true;
}

const BUILD_MANIFEST_FILENAME = 'station-build.json';

export function normalizeLifecycleHost(host?: string): string {
  if (host === undefined) return '0.0.0.0';
  const normalized = host.trim();
  if (isIP(normalized) === 0) {
    throw new Error(
      `Invalid --host value ${JSON.stringify(host)}. Expected an IPv4 or IPv6 address.`,
    );
  }
  return normalized;
}

function hostForUrl(host: string): string {
  const probeHost =
    host === '0.0.0.0' ? 'localhost' : host === '::' ? '::1' : host;
  return isIP(probeHost) === 6 ? `[${probeHost}]` : probeHost;
}

/** Whether a listener bound to `host` answers on a loopback address. */
function listensOnLoopback(host: string): boolean {
  return (
    host === '0.0.0.0' ||
    host === '::' ||
    host === '::1' ||
    host.startsWith('127.')
  );
}

function getReservedPorts(
  record: Pick<InstanceStateRecord, 'serverPort' | 'uiPort' | 'consentPort'>,
) {
  return getInstanceServicePorts(record);
}

export function validateLifecyclePorts(
  serverPort: number,
  uiPort: number,
  // Optional so callers that never customize the consent port keep the same
  // derivation the runtime uses (station#3677). An explicit --consent-port
  // flows through here and gets the same validation and distinctness check.
  consentPort: number = Number.isInteger(serverPort) ? serverPort + 3 : NaN,
): void {
  if (!Number.isInteger(serverPort) || serverPort < 1 || serverPort > 65_532) {
    throw new Error(
      `Invalid server port ${serverPort}. Expected an integer from 1 through 65532 so voice and consent ports remain in range.`,
    );
  }
  if (!Number.isInteger(uiPort) || uiPort < 1 || uiPort > 65_535) {
    throw new Error(
      `Invalid UI port ${uiPort}. Expected an integer from 1 through 65535.`,
    );
  }
  if (
    !Number.isInteger(consentPort) ||
    consentPort < 1 ||
    consentPort > 65_535
  ) {
    throw new Error(
      `Invalid consent port ${consentPort}. Expected an integer from 1 through 65535.`,
    );
  }
  const ports = [serverPort, serverPort + 2, consentPort, uiPort];
  if (new Set(ports).size !== ports.length) {
    throw new Error(
      `Station listener ports must be distinct: server ${serverPort}, voice ${serverPort + 2}, consent ${consentPort}, UI ${uiPort}.`,
    );
  }
}

function formatReservedPorts(
  record: Pick<InstanceStateRecord, 'serverPort' | 'uiPort' | 'consentPort'>,
): string {
  return `${record.serverPort} (server), ${record.serverPort + 2} (voice), ${record.consentPort ?? record.serverPort + 3} (consent), ${record.uiPort} (ui)`;
}

function assertNoPortConflicts(
  instanceId: string,
  projectHome: string,
  serverPort: number,
  uiPort: number,
  consentPort: number = serverPort + 3,
): void {
  const requested = new Set(
    getInstanceServicePorts({ serverPort, uiPort, consentPort }),
  );
  const conflicts = listRunningInstances({ projectHome }).filter((record) => {
    if (record.instanceId === instanceId) return false;
    return getReservedPorts(record).some((port) => requested.has(port));
  });

  if (conflicts.length === 0) return;

  throw new Error(
    [
      'start is blocked because the requested ports overlap another live Station instance.',
      `Requested: ${formatReservedPorts({ serverPort, uiPort, consentPort })}`,
      ...conflicts.map(
        (record) =>
          `  - ${record.instanceId} reserves ${formatReservedPorts(record)}`,
      ),
    ].join('\n'),
  );
}

/**
 * `station start` as a home-registry producer (station#2904, slice 2).
 *
 * Until now the CLI only wrote the CWD-anchored `.station/instances/*` state,
 * so from `<STATION_HOME>/instances.json`'s point of view a CLI-started
 * server did not exist — the Desktop sidecar and service installs publish
 * there, `lazy-start`/`doctor` read there, and #2955's warning had to keep a
 * checkout-scoped fallback to see its own siblings. The registry's
 * `InstanceType` union reserved `'inline' | 'worktree'` for exactly this
 * producer; nothing wrote them before.
 *
 * Ordering follows service.ts's #1983 rule: persist only AFTER the fallible
 * start has succeeded, so a failed start never durably registers.
 *
 * Best-effort by the same reasoning as the shared-home warning: the registry
 * read/write throws on a corrupt or loosely-permissioned file, and `start`
 * predates this feature — it must not begin failing because of it. Degrades
 * with one stderr note, never silently.
 *
 * `birth` pairs the pid with a process-birth fingerprint so a pid-reused
 * stale entry reads as dead, not alive — closing, for these entries, the
 * aliasing blind spot the #2955 review named.
 */
export function instanceTypeForCheckout(
  root: string = CWD,
): 'inline' | 'worktree' {
  try {
    // In a linked git worktree `.git` is a FILE ("gitdir: ..."); in the
    // primary checkout it is a directory. Non-git roots (an installed CLI
    // running from a resource dir) are plain 'inline'.
    return statSync(join(root, '.git')).isFile() ? 'worktree' : 'inline';
  } catch {
    return 'inline';
  }
}

export function registerStartInHomeRegistry(
  instanceId: string,
  projectHome: string,
  serverPort: number,
  uiPort: number,
  serverPid: number,
  consentPort?: number,
  host?: string,
): void {
  try {
    // OWNERSHIP GUARDS, now inside the shared module's mutation lock
    // (station#3047 closed the read-then-write TOCTOU that #2904's review
    // accepted here):
    // - 'protected-type': service installs and the Desktop sidecar publish
    //   into this registry under the SAME id grammar, and a service entry is
    //   durable origin-policy authority (#1983) — never adopt or displace
    //   one, even when no process is running.
    // - 'live-owner': the DEFAULT×DEFAULT path — two checkouts both running
    //   `station start` on one home. Overwriting would erase the sibling
    //   from every home-wide reader, and the warning's id-keyed
    //   self-exclusion would then hide the very entry we clobbered.
    const claim = claimInstanceEntry(
      instanceId,
      {
        port: serverPort,
        uiPort,
        consentPort: consentPort ?? serverPort + 3,
        // The address the UI listener bound, so `station open` links to it.
        ...(host ? { host } : {}),
        type: instanceTypeForCheckout(),
        status: 'running',
        pid: serverPid,
        birth: lookupProcessBirthFingerprint(serverPid) ?? undefined,
        startedAt: new Date().toISOString(),
        checkout: CWD,
      },
      { home: projectHome, protectedTypes: ['service', 'sidecar'] },
    );
    if (!claim.written) {
      const { existing } = claim;
      process.stderr.write(
        claim.reason === 'protected-type'
          ? `\nWarning: instance id '${instanceId}' is registered as type '${existing.type}' in this home's registry; not overwriting it. Choose a different --instance name to make this start visible home-wide.\n`
          : `\nWarning: instance id '${instanceId}' is already registered by a live instance (pid ${existing.pid}${existing.checkout ? ` from ${existing.checkout}` : ''}); not overwriting it. This start will not be visible home-wide — use a distinct --instance name.\n`,
      );
      return;
    }
  } catch (error) {
    process.stderr.write(
      `\nWarning: could not record this instance in the home registry (${(error as Error).message}); lazy-start and the shared-home check will not see it.\n`,
    );
  }
}

/**
 * Remove this instance's registry entry on stop — identity-checked: only
 * when the entry's pid matches the record we are stopping, so a stop racing
 * a newer start of the same instance id cannot remove the newer entry.
 */
export function unregisterStopFromHomeRegistry(
  instanceId: string,
  projectHome: string,
  serverPid: number | null,
): void {
  try {
    // Same ownership guard as registration — never delete an entry another
    // surface owns, even on id collision — with identity and type checks
    // inside the shared module's lock (station#3047).
    removeOwnedInstance(instanceId, {
      home: projectHome,
      pid: serverPid,
      ownTypes: ['inline', 'worktree'],
    });
  } catch {
    // A corrupt registry must not block a stop. The stale entry degrades
    // gracefully anyway: its pid dies with the process, and every reader
    // filters on liveness.
  }
}

export function resolveBuildPaths(instanceId: string): BuildPaths {
  // A prebuilt archive ships one build and no toolchain to make another.
  // Nothing in a build is instance-specific (buildApplication varies only its
  // output directories), so every instance of an archive serves that build.
  if (LIFECYCLE_CODE_ROOT.kind === 'prebuilt-archive') {
    return { server: 'dist-server', ui: 'dist-ui', shared: true };
  }
  if (instanceId === DEFAULT_INSTANCE_ID) {
    return { server: 'dist-server', ui: 'dist-ui' };
  }
  return {
    server: `dist-server-${instanceId}`,
    ui: `dist-ui-${instanceId}`,
  };
}

/**
 * Removes an instance's own build directories. The one place build outputs
 * are deleted on an instance's behalf; a shared build is left untouched.
 */
function removeOwnedBuildOutputs(buildPaths: BuildPaths): void {
  if (buildPaths.shared) return;
  // Finder can create .DS_Store during removal. Retry transient
  // ENOTEMPTY/EBUSY for these owned outputs; a persistent failure still fails.
  for (const output of [buildPaths.server, buildPaths.ui]) {
    rmDirSyncRetrying(join(CWD, output), { maxRetries: 3, retryDelay: 100 });
  }
}

function getBuildManifestPath(buildPaths: BuildPaths): string {
  return join(CWD, buildPaths.server, BUILD_MANIFEST_FILENAME);
}

/** Only a source tree builds, so only a source tree has candidates. */
function sourceBuildCandidatesDir(): string {
  const { buildCandidatesDir } = resolveLifecycleState();
  if (buildCandidatesDir === null) {
    throw new Error(
      `A prebuilt Station archive (${CWD}) has no build candidates.`,
    );
  }
  return buildCandidatesDir;
}

function createCandidateBuildPaths(instanceId: string): {
  buildPaths: BuildPaths;
  root: string;
} {
  const parent = sourceBuildCandidatesDir();
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, `${instanceId}-`));
  // Build paths are relative to the code root, which contains the candidates.
  const relativeRoot = relative(CWD, root);
  return {
    root,
    buildPaths: {
      server: join(relativeRoot, 'server'),
      ui: join(relativeRoot, 'ui'),
    },
  };
}

/**
 * station#1869: best-effort sweep of orphaned candidate dirs left by a
 * supervisor killed mid-build (launchd/systemd KeepAlive). Each candidate
 * dir name starts with its `<instanceId>-`, so only same-instance orphans
 * are removed — a sibling INSTANCE's in-flight build is never touched.
 *
 * It does NOT protect a concurrent build of the SAME instance: on POSIX
 * `rmSync` succeeds against a directory another process is actively writing
 * (there is no Windows-style share lock to fail on), so a same-instance
 * concurrent build would lose its candidate here. Nothing serializes that
 * today — `buildApplication` takes no lock — so this is an accepted, narrow
 * hazard: two builds of the SAME instance from the same checkout are already
 * unsupported (they also race on the promotion `renameSync`). The `catch`
 * below is for permission/ENOENT races, NOT for in-use protection
 * (station#1867 review round).
 */
export function pruneStaleBuildCandidates(instanceId: string): void {
  const parent = sourceBuildCandidatesDir();
  let entries: import('node:fs').Dirent[];
  try {
    entries = readdirSync(parent, { withFileTypes: true });
  } catch {
    return;
  }
  const prefix = `${instanceId}-`;
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
    try {
      rmSync(join(parent, entry.name), { recursive: true, force: true });
    } catch {
      // A locked/busy directory belongs to an in-flight build — leave it.
    }
  }
}

function assertCandidateBuild(buildPaths: BuildPaths): BuildManifest {
  if (!hasCompleteBuildOutputs(buildPaths)) {
    throw new Error(
      'Candidate build did not produce complete server and UI artifacts.',
    );
  }
  const manifest = (() => {
    try {
      return validateBuildManifest(
        JSON.parse(readFileSync(getBuildManifestPath(buildPaths), 'utf-8')),
      );
    } catch {
      return null;
    }
  })();
  if (!manifest) {
    throw new Error(
      'Candidate build provenance manifest is missing or invalid.',
    );
  }
  return manifest;
}

class CandidatePromotionError extends Error {
  constructor(
    message: string,
    readonly preserveCandidateRoot: boolean,
  ) {
    super(message);
    this.name = 'CandidatePromotionError';
  }
}

function promoteCandidateBuild(
  candidateRoot: string,
  candidate: BuildPaths,
  active: BuildPaths,
): void {
  if (active.shared) {
    throw new Error(
      `Refusing to replace the shared build ${active.server}/ and ${active.ui}/ on one instance's behalf.`,
    );
  }
  // Both candidates and both backups live on the checkout filesystem, so
  // each rename is atomic. The pair cannot be one filesystem transaction;
  // explicit rollback restores both prior directories if any rename fails.
  const activeServer = join(CWD, active.server);
  const activeUi = join(CWD, active.ui);
  const candidateServer = join(CWD, candidate.server);
  const candidateUi = join(CWD, candidate.ui);
  const previousServer = join(candidateRoot, 'previous-server');
  const previousUi = join(candidateRoot, 'previous-ui');
  let serverBackedUp = false;
  let uiBackedUp = false;
  let serverPromoted = false;
  let uiPromoted = false;

  try {
    if (existsSync(activeServer)) {
      renameSync(activeServer, previousServer);
      serverBackedUp = true;
    }
    if (existsSync(activeUi)) {
      renameSync(activeUi, previousUi);
      uiBackedUp = true;
    }
    renameSync(candidateServer, activeServer);
    serverPromoted = true;
    renameSync(candidateUi, activeUi);
    uiPromoted = true;
  } catch (promotionError) {
    const rollbackErrors: string[] = [];
    const rollback = (action: () => void) => {
      try {
        action();
      } catch (error) {
        rollbackErrors.push(
          error instanceof Error ? error.message : String(error),
        );
      }
    };
    if (uiPromoted)
      rollback(() => rmSync(activeUi, { recursive: true, force: true }));
    if (serverPromoted) {
      rollback(() => rmSync(activeServer, { recursive: true, force: true }));
    }
    if (uiBackedUp) rollback(() => renameSync(previousUi, activeUi));
    if (serverBackedUp)
      rollback(() => renameSync(previousServer, activeServer));

    const reason =
      promotionError instanceof Error
        ? promotionError.message
        : String(promotionError);
    throw new CandidatePromotionError(
      rollbackErrors.length === 0
        ? `Failed to promote candidate build; previous build restored. ${reason}`
        : `Failed to promote candidate build and restore the previous build. ${reason} Rollback errors: ${rollbackErrors.join('; ')} Recovery artifacts preserved at ${candidateRoot}.`,
      rollbackErrors.length > 0,
    );
  }
}

function validateBuildManifest(value: unknown): BuildManifest | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<BuildManifest>;
  if (
    typeof candidate.sha !== 'string' ||
    !/^[0-9a-f]{40}$/i.test(candidate.sha) ||
    typeof candidate.branch !== 'string' ||
    candidate.branch.trim().length === 0 ||
    typeof candidate.builtAt !== 'string' ||
    !Number.isFinite(Date.parse(candidate.builtAt))
  ) {
    return null;
  }
  return {
    sha: candidate.sha,
    branch: candidate.branch,
    builtAt: candidate.builtAt,
  };
}

/** Bound on every checkout HEAD read (stamp writer and checker). */
const SOURCE_HEAD_READ_TIMEOUT_MS = 5_000;

function resolveSourceBuildManifest(): BuildManifest {
  if (existsSync(join(CWD, '.git'))) {
    const git = resolveGitInfo(CWD);
    // station#2689: the same scrubbed, bounded read `checkSourceBuildStamp`
    // uses, so an inherited GIT_DIR cannot make the stamp this writes
    // disagree with the HEAD it is later checked against.
    const sha = readGitHeadSha(git.gitRoot, SOURCE_HEAD_READ_TIMEOUT_MS);
    const manifest = validateBuildManifest({
      sha,
      // Detached release checkouts report `HEAD`; the promotion runner can
      // retain the verified source branch explicitly without weakening the
      // immutable SHA derived from the checkout itself.
      branch: process.env.STATION_BUILD_BRANCH || git.branch,
      builtAt: new Date().toISOString(),
    });
    if (manifest) return manifest;
    throw new Error('Cannot write build provenance: git identity is invalid.');
  }

  const gitMetadataPath = join(CWD, '.git');
  const releaseManifestPath = join(CWD, PACKAGED_RELEASE_MANIFEST_FILENAME);
  const releaseManifest = (() => {
    try {
      return validatePackagedReleaseManifest(
        JSON.parse(readFileSync(releaseManifestPath, 'utf-8')),
      );
    } catch {
      return null;
    }
  })();
  if (!releaseManifest) {
    const manifestCondition = existsSync(releaseManifestPath)
      ? 'is invalid'
      : 'is missing';
    throw new Error(
      `Cannot write build provenance: Git metadata is absent at ${gitMetadataPath}; packaged release manifest ${manifestCondition} at ${releaseManifestPath}.`,
    );
  }
  return {
    sha: releaseManifest.sha,
    branch: `v${packagedReleaseVersion(releaseManifest)}`,
    builtAt: new Date().toISOString(),
  };
}

export function readBuildManifest(
  instanceId = DEFAULT_INSTANCE_ID,
): BuildManifest | null {
  try {
    return validateBuildManifest(
      JSON.parse(
        readFileSync(
          getBuildManifestPath(resolveBuildPaths(instanceId)),
          'utf-8',
        ),
      ),
    );
  } catch {
    return null;
  }
}

/**
 * station#2689: whether this source checkout's build stamp can back a managed
 * boot. `start()` pins the supervisor's expected sha to `station-build.json`
 * (`'unknown'` when absent) while the server reports its esbuild-baked sha, so
 * a bundle built by `npm run build` — which never writes the stamp — fails
 * every boot with "managed boot identity mismatch". A stamp whose sha differs
 * from HEAD records a build of other sources.
 *
 * Scoped to source checkouts (`.git` present, as a directory or a linked
 * worktree's file). A packaged release has no checkout HEAD to compare
 * against; its provenance is `.station-release.json`, validated by the
 * packaged install/upgrade path, and is not judged here.
 *
 * HEAD is read with a bounded, scrubbed git call. When it cannot be read,
 * a present stamp is `unverifiable` (no verdict) and a missing one carries
 * `headError`: a rebuild could not stamp it either, because `buildApplication`
 * derives the stamp from the same HEAD.
 */
export type SourceBuildStampCheck =
  | { status: 'not-source-checkout' }
  | { status: 'current' }
  | { status: 'unverifiable'; manifestPath: string; headError: string }
  | { status: 'missing'; manifestPath: string; headError?: string }
  | {
      status: 'mismatch';
      manifestPath: string;
      stampSha: string;
      headSha: string;
    };

export function checkSourceBuildStamp(
  instanceId: string,
): SourceBuildStampCheck {
  if (!existsSync(join(CWD, '.git'))) return { status: 'not-source-checkout' };
  const manifestPath = getBuildManifestPath(resolveBuildPaths(instanceId));
  const stamp = readBuildManifest(instanceId);
  let headSha: string | undefined;
  let headError: string | undefined;
  try {
    headSha = readGitHeadSha(CWD, SOURCE_HEAD_READ_TIMEOUT_MS);
  } catch (error) {
    headError = error instanceof Error ? error.message : String(error);
  }
  if (!stamp) {
    return headError === undefined
      ? { status: 'missing', manifestPath }
      : { status: 'missing', manifestPath, headError };
  }
  if (headSha === undefined) {
    return { status: 'unverifiable', manifestPath, headError: headError! };
  }
  if (stamp.sha !== headSha) {
    return { status: 'mismatch', manifestPath, stampSha: stamp.sha, headSha };
  }
  return { status: 'current' };
}

/** True when a `buildApplication` run can repair the stamp. */
export function sourceBuildStampNeedsRebuild(
  check: SourceBuildStampCheck,
): boolean {
  return (
    check.status === 'mismatch' ||
    (check.status === 'missing' && check.headError === undefined)
  );
}

/** Why the stamp cannot back a managed boot, or null when nothing is wrong. */
export function describeSourceBuildStampProblem(
  check: SourceBuildStampCheck,
): string | null {
  switch (check.status) {
    case 'missing':
      return check.headError === undefined
        ? `build stamp ${check.manifestPath} is missing or invalid (a plain \`npm run build\` does not write it)`
        : `build stamp ${check.manifestPath} is missing or invalid, and the checkout HEAD cannot be read (${check.headError}), so no build can write it`;
    case 'mismatch':
      return `build stamp ${check.manifestPath} records sha ${check.stampSha}, but the checkout HEAD is ${check.headSha}`;
    default:
      return null;
  }
}

function resolveBuildTarget(options: BuildOptions = {}) {
  const serverPort = options.serverPort ?? DEFAULT_SERVER_PORT;
  const uiPort = options.uiPort ?? DEFAULT_UI_PORT;
  validateLifecyclePorts(serverPort, uiPort);
  const projectHome = resolveLifecycleHomeTarget({
    baseDir: options.baseDir,
  }).projectHome;
  const instanceId =
    options.instanceId ||
    resolveLifecycleInstanceId({
      instanceName: options.instanceName,
      projectHome,
      serverPort,
      uiPort,
    });
  return { instanceId, buildPaths: resolveBuildPaths(instanceId) };
}

export async function buildApplication(
  options: BuildOptions = {},
): Promise<BuildManifest> {
  const { instanceId, buildPaths: activeBuildPaths } =
    resolveBuildTarget(options);
  if (LIFECYCLE_CODE_ROOT.kind === 'prebuilt-archive') {
    throw new Error(
      [
        `This is a prebuilt Station archive (${CWD}): nothing to build.`,
        `It ships its server and UI already built in ${activeBuildPaths.server}/ and ${activeBuildPaths.ui}/, which every instance uses.`,
        'Run `station start` without --build.',
      ].join('\n'),
    );
  }
  // station#1869: a supervisor (launchd/systemd KeepAlive) killed mid-build
  // leaves orphan candidate dirs under `.station/build-candidates/`. They do
  // not collide with a fresh `mkdtempSync`, but they accumulate, and a
  // promotion that preserved its candidate root (rollback errors) can leave a
  // `previous-*` dir that a later `renameSync` target may not be able to
  // overwrite — surfacing as ENOTEMPTY. Sweep stale siblings before creating
  // this build's candidate. Best-effort: a sweep failure does not block the
  // build, which creates its own unique candidate dir regardless.
  pruneStaleBuildCandidates(instanceId);
  const candidate = createCandidateBuildPaths(instanceId);
  console.log(`Building application for instance ${instanceId}...`);
  const buildEnv = {
    ...process.env,
    STATION_BUILD_SERVER_DIR: candidate.buildPaths.server,
    STATION_BUILD_UI_DIR: candidate.buildPaths.ui,
  };
  let preserveCandidateRoot = false;
  /**
   * station#3669: a failed build step must READ as a failed start. `execSync`
   * throws `Command failed: npm run build:ui`, which names the command but not
   * what it was for or what it cost — the reader is left to infer whether
   * anything was promoted or served. It was not: the candidate is discarded in
   * the `finally` below and `promoteCandidateBuild` is never reached, so the
   * previously active build stays exactly as it was and nothing is started.
   * Say that, on the first line of the failure, next to the step that failed.
   */
  const runBuildStep = (label: string, command: string) => {
    try {
      execSync(command, {
        cwd: CWD,
        stdio: 'inherit',
        env: buildEnv,
        windowsHide: true,
      });
    } catch (error) {
      // The step's OWN message stays in the text, not just in `cause`: it is
      // the only part that says what actually went wrong, and a wrapper that
      // replaces it makes the report shorter and less useful at once.
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `${label} build failed (${command}): ${detail}\nThe start was ` +
          'refused — nothing was promoted and no server was started; the ' +
          'previous build is untouched.',
        { cause: error },
      );
    }
  };

  try {
    // The Basis MCP app bundles are git-ignored build output that both
    // bundles below resolve as ordinary modules. Generating here makes
    // `station build` self-sufficient for every caller: most reach it without
    // having installed at all, and the container's build stage never
    // installed with the generator present. `upgrade()` is the exception —
    // #1747 routed it through `npm run dependencies:install`, whose
    // `generateBuildInputs` already wrote these bundles minutes earlier — so
    // that one path regenerates them. The generator is deterministic and
    // cheap, and a build step that depends on who called it would be worse.
    runBuildStep('Basis MCP apps', 'npm run basis:mcp:generate');
    runBuildStep('Server', 'npm run build:server');
    runBuildStep('UI', 'npm run build:ui');

    const manifest = resolveSourceBuildManifest();
    writeFileSync(
      getBuildManifestPath(candidate.buildPaths),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );
    const validatedManifest = assertCandidateBuild(candidate.buildPaths);
    promoteCandidateBuild(
      candidate.root,
      candidate.buildPaths,
      activeBuildPaths,
    );
    console.log(
      `  ✓ Built ${validatedManifest.sha} (${validatedManifest.branch})`,
    );
    return validatedManifest;
  } catch (error) {
    preserveCandidateRoot =
      error instanceof CandidatePromotionError && error.preserveCandidateRoot;
    throw error;
  } finally {
    if (!preserveCandidateRoot) {
      try {
        rmDirSyncRetrying(candidate.root, { maxRetries: 3, retryDelay: 100 });
      } catch {
        // Cleanup must neither hide the original build failure nor turn an
        // already promoted build into a failed start. Keep the directory for
        // the next same-instance sweep and make that outcome visible.
        console.warn(`Build cleanup deferred: ${candidate.root}`);
      }
    }
  }
}

export function isInstalled(instanceId = DEFAULT_INSTANCE_ID): boolean {
  return hasCompleteBuildOutputs(resolveBuildPaths(instanceId));
}

/** A complete build has the two regular files the supervised process serves. */
function hasCompleteBuildOutputs(buildPaths: BuildPaths): boolean {
  try {
    return (
      statSync(join(CWD, buildPaths.server, SERVER_ENTRY_FILENAME)).isFile() &&
      statSync(join(CWD, buildPaths.ui, 'index.html')).isFile()
    );
  } catch {
    return false;
  }
}

const SOURCE_EXTS = ['.ts', '.tsx', '.css', '.mjs'];
const SOURCE_SCAN_SKIP = new Set([
  'node_modules',
  'dist',
  '__tests__',
  'coverage',
  '.turbo',
  'build',
]);

function newestSourceMtimeMs(dir: string): number {
  const entries = (() => {
    try {
      return readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
  })();
  let newest = 0;
  for (const entry of entries) {
    if (entry.name.startsWith('.') || SOURCE_SCAN_SKIP.has(entry.name))
      continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      newest = Math.max(newest, newestSourceMtimeMs(full));
    } else if (SOURCE_EXTS.some((ext) => entry.name.endsWith(ext))) {
      try {
        newest = Math.max(newest, statSync(full).mtimeMs);
      } catch {
        // Unreadable file; ignore.
      }
    }
  }
  return newest;
}

/**
 * True when the instance's built server bundle is not current — either its
 * entry is absent, or source files are newer than it (a `start` without
 * `--build` would run stale bytecode). Cheap heuristic: newest source mtime vs
 * the complete build's server entry mtime. Exported so the service supervisor
 * (`service-run.ts`) can decide to BUILD rather than warn — a stale build
 * under a launchd/systemd KeepAlive supervisor crashes on boot, the supervisor
 * restarts, and the loop repeats (station#1869). The absent-entry case is the
 * same loop by a different route (station#2271). The supervisor's stale-build
 * decision is its early defense; `start()` is the second defense, rebuilding
 * whenever `isInstalled()` rejects incomplete artifacts.
 */
export function isBuildStale(buildPaths: BuildPaths): boolean {
  if (!hasCompleteBuildOutputs(buildPaths)) return true;
  let buildMs: number;
  try {
    buildMs = statSync(
      join(CWD, buildPaths.server, SERVER_ENTRY_FILENAME),
    ).mtimeMs;
  } catch {
    // A failed stat is not current; fail closed so the supervisor rebuilds.
    return true;
  }
  const sourceMs = Math.max(
    newestSourceMtimeMs(join(CWD, 'src-server')),
    newestSourceMtimeMs(join(CWD, 'src-ui')),
    newestSourceMtimeMs(join(CWD, 'packages')),
  );
  return sourceMs > buildMs;
}

/**
 * Prints the sha this build serves against the current source's sha, and
 * warns when they differ, so reusing an existing build (no `--build`) never
 * looks silently truthful (station#3669b). Reuses `resolveSourceBuildManifest`
 * — the exact derivation `buildApplication` stamps into a build's own
 * manifest — rather than adding a second sha resolver; the mtime-based
 * `isBuildStale` check above answers a different question ("did source files
 * change since the build's mtime") and cannot detect a checkout that moved to
 * a different commit without touching file mtimes.
 */
function warnIfBuildStale(buildPaths: BuildPaths): void {
  if (isBuildStale(buildPaths)) {
    console.log(
      '⚠️  Source has changed since the last build — re-run with --build to pick up changes.',
    );
  }
  const servedManifest = validateBuildManifest(
    (() => {
      try {
        return JSON.parse(
          readFileSync(getBuildManifestPath(buildPaths), 'utf-8'),
        );
      } catch {
        return null;
      }
    })(),
  );
  if (!servedManifest) return;
  let headSha: string;
  try {
    headSha = resolveSourceBuildManifest().sha;
  } catch {
    // No git checkout and no packaged release manifest to compare against
    // (should not occur for a build that itself required one to be written);
    // nothing to report.
    return;
  }
  console.log(`  Serving build ${servedManifest.sha} (HEAD ${headSha})`);
  if (servedManifest.sha !== headSha) {
    console.log(
      `⚠️  Served build ${servedManifest.sha} does not match HEAD ${headSha} — re-run with --build to pick up changes.`,
    );
  }
}

// Measured cold starts are roughly 5.5s unloaded, but provider discovery on a
// busy development host can exceed 60s. One shared 90s budget remains bounded
// while preventing the durable service supervisor from killing a healthy boot
// before the outer service-install readiness gate can observe it. Under real
// host load even that budget can miss a healthy boot (#2646): when the caller
// supplies `childAlive`, the deadline extends — bounded, logged, and only for
// failure kinds consistent with a slow boot — see waitForIdentity.
const STARTUP_READINESS_TIMEOUT_MS = 90_000;
const IDENTITY_WAIT_EXTENSION_MS = 45_000;
const IDENTITY_WAIT_MAX_EXTENSIONS = 2;
/**
 * The WORST-CASE readiness budget, exported so the supervisors that bound this
 * wait state the relationship by computing it instead of restating a number
 * that silently drifts (#2646).
 *
 * `STARTUP_READINESS_TIMEOUT_MS` is a BASE, not a total: only a caller that
 * supplies `childAlive` can extend it, and today that is exactly `start()`'s
 * waits: the two identity waits and the two TCP listener waits (#2964).
 * Every other budget in the tree that once matched 90s is now an INDEPENDENT
 * supervisor, not a mirror.
 */
export const STARTUP_READINESS_MAX_TIMEOUT_MS =
  STARTUP_READINESS_TIMEOUT_MS +
  IDENTITY_WAIT_EXTENSION_MS * IDENTITY_WAIT_MAX_EXTENSIONS;
const IDENTITY_REQUEST_TIMEOUT_MESSAGE = 'Identity readiness request timed out';
const INTERNAL_API_TOKEN_HEADER = 'x-station-internal-token';
const INTERNAL_PROXY_CALLER_HEADER = 'x-station-proxy-caller';

/**
 * Classification of one identity-wait attempt's failure (#2646). The kinds
 * that matter to the deadline policy:
 * - 'no-listener': the request failed at the network level — on this
 *   localhost boot path that means the child has not bound its TCP port yet
 *   (refused/reset/aborted connects dominate). Consistent with a slow boot.
 * - 'request-timeout': our own per-attempt deadline sentinel fired — a
 *   listener may exist but the HTTP round-trip stalled (load). Consistent
 *   with a slow boot.
 * - 'identity-mismatch': a process ANSWERED with the wrong boot triple —
 *   positive evidence something else owns the port (lost port race or a
 *   draining previous boot). Never grounds for extending the deadline.
 * - 'http-error': a listener answered non-2xx.
 * - 'supervisor-not-serving': the boot triple matched, but the supervisor
 *   did not confirm the API read came from a stable serving generation.
 */
export type IdentityWaitFailureKind =
  | 'no-listener'
  | 'request-timeout'
  | 'gateway-unavailable'
  | 'supervisor-not-serving'
  | 'http-error'
  | 'identity-mismatch';

/**
 * The failure kinds consistent with a child that is still booting, and so the
 * only ones that may extend the readiness deadline.
 *
 * `gateway-unavailable` is here because of the HOSTED boot path: `start()`
 * probes the SERVER's identity through the UI port when a hosted probe
 * authority is in play, so "UI already up, server still booting" surfaces as
 * the proxy's own 502/503/504 rather than a refused connect. Treating that as
 * a hard error made the flagship slow-boot case the one case that could not
 * extend. It is deliberately narrow: 500 (a real server error), and every 4xx
 * (auth/config — more time cannot fix it), stay non-extendable `http-error`.
 */
const SLOW_BOOT_FAILURE_KINDS: ReadonlySet<IdentityWaitFailureKind> = new Set([
  'no-listener',
  'request-timeout',
  'gateway-unavailable',
]);

/** Proxy/upstream codes meaning "the thing behind me has not answered yet". */
const GATEWAY_UNAVAILABLE_STATUSES: ReadonlySet<number> = new Set([
  502, 503, 504,
]);

export function classifyIdentityWaitStatus(
  status: number,
): Extract<IdentityWaitFailureKind, 'gateway-unavailable' | 'http-error'> {
  return GATEWAY_UNAVAILABLE_STATUSES.has(status)
    ? 'gateway-unavailable'
    : 'http-error';
}

export function classifyIdentityWaitError(
  error: unknown,
): Extract<IdentityWaitFailureKind, 'no-listener' | 'request-timeout'> {
  const message = error instanceof Error ? error.message : String(error);
  return message === IDENTITY_REQUEST_TIMEOUT_MESSAGE
    ? 'request-timeout'
    : 'no-listener';
}

export interface IdentityWaitOptions {
  /** The parent that must admit the API generation during supervised start. */
  supervisor?: { target: SupervisorRequestTarget; pid: number; port: number };
  /**
   * Liveness probe for the supervised child whose readiness is being awaited.
   * Providing it opts into bounded deadline extension: when the base deadline
   * expires while the child is alive and the most recent failure is
   * 'no-listener' or 'request-timeout' (slow boot under load, #2646), the
   * wait extends by `extensionMs`, at most `maxExtensions` times, logging
   * each extension distinctly. An 'identity-mismatch' or 'http-error' at the
   * deadline never extends — those are positive evidence the port answers
   * and is not this child. A genuinely wedged boot is still killed at the
   * bounded cap (default 90s + 2×45s).
   */
  childAlive?: () => boolean;
  /**
   * A supervised start: what its failed tries came to so far, if any. With it
   * the supervisor alone judges whether the start still moves, so this wait
   * has no end of its own while the supervisor lives and nothing else answers
   * on the port. It says each failed try once, and stops after a few.
   */
  failedStarts?: () => StartRecord | undefined;
  /**
   * A service: it waits on, and the page says why, instead of stopping. A
   * version `on-trial` stops when it crashes at every start, so that an update
   * goes back at once.
   */
  keepTrying?: boolean | 'on-trial';
  /** Told of each start that failed since this wait began. */
  onFailedStart?: (failed: StartRecord) => void;
  extensionMs?: number;
  maxExtensions?: number;
  log?: (line: string) => void;
  /**
   * Stops the wait (rejecting) once aborted: `start()` aborts its sibling
   * readiness waits as soon as one of them fails (#2805).
   */
  signal?: AbortSignal;
}

/**
 * The readiness wait gave up because the child it waits for has exited
 * (#2805): a server that failed its startup exits at once, and waiting out
 * the full readiness deadline for it only delays the error by ~90s.
 */
export function childExitedBeforeReadinessMessage(
  url: string,
  lastFailure: string,
  lastKind: IdentityWaitFailureKind | null,
  mismatchDetail = '',
): string {
  // Something else answered with another boot's identity: the station#1177
  // lost port race (our child failed to bind and exited). Say so, with the
  // differing fields, rather than claim nothing answered.
  if (lastKind === 'identity-mismatch') {
    return `Station process exited; ${url} answered as a different instance (${lastFailure}): ${mismatchDetail}`;
  }
  if (lastKind === 'supervisor-not-serving') {
    return `Station supervisor exited before confirming an admitted API generation at ${url}`;
  }
  if (lastKind === 'http-error' || lastKind === 'gateway-unavailable') {
    return `Station process exited; ${url} answered ${lastFailure}`;
  }
  return `Station process exited before ${url} answered (${lastFailure})`;
}

function throwIfReadinessAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new Error('Readiness wait abandoned');
}

type StartupIdentity = { instanceId: string; sha: string; bootId: string };

function matchesStartupIdentity(
  expected: StartupIdentity,
  actual: Partial<StartupIdentity>,
): boolean {
  return (
    actual.instanceId === expected.instanceId &&
    actual.sha === expected.sha &&
    actual.bootId === expected.bootId
  );
}

async function confirmAdmittedIdentity(
  supervisor: NonNullable<IdentityWaitOptions['supervisor']>,
  expected: StartupIdentity,
  url: string,
  signal: AbortSignal,
  headers?: Readonly<Record<string, string>>,
): Promise<boolean> {
  const binding = {
    pid: supervisor.pid,
    port: supervisor.port,
  };
  const first = await readAdmittedGeneration(
    supervisor.target,
    binding,
    signal,
  );
  if (!first) return false;
  // HTTP reports the launch identity, which a replacement inherits. The
  // supervisor reports a separate boot ID for each generation. Hold that
  // admission fixed across a fresh HTTP identity read.
  const response = await requestIdentity(url, signal, headers, true);
  if (!response.ok) {
    await response.body?.cancel();
    return false;
  }
  if (
    !matchesStartupIdentity(
      expected,
      (await response.json()) as Partial<StartupIdentity>,
    )
  )
    return false;
  const last = await readAdmittedGeneration(supervisor.target, binding, signal);
  return (
    last?.generation === first.generation &&
    last.pid === first.pid &&
    last.bootId === first.bootId
  );
}

export async function waitForIdentity(
  url: string,
  expected: StartupIdentity,
  timeoutMs = STARTUP_READINESS_TIMEOUT_MS,
  headers?: Readonly<Record<string, string>>,
  options?: IdentityWaitOptions,
): Promise<void> {
  const extensionMs = options?.extensionMs ?? IDENTITY_WAIT_EXTENSION_MS;
  const maxExtensions = options?.maxExtensions ?? IDENTITY_WAIT_MAX_EXTENSIONS;
  const log = options?.log ?? console.log;
  let deadline = Date.now() + timeoutMs;
  let extensionsUsed = 0;
  let lastFailure = 'No response received';
  let lastKind: IdentityWaitFailureKind | null = null;
  // station#2689: which triple fields differed on the last mismatch, and both
  // values. Kept out of `lastFailure` so the parenthesised reason stays the
  // exact phrase `classifyStartFailure` (scripts/run-e2e-suite.mjs) matches.
  let lastMismatchDetail = '';
  const before = options?.failedStarts?.();
  let told = before?.lastAt;
  while (true) {
    throwIfReadinessAborted(options?.signal);
    const failed = options?.failedStarts?.();
    if (failed && failed.lastAt !== told) {
      told = failed.lastAt;
      options?.onFailedStart?.(failed);
      if (
        options?.keepTrying
          ? options.keepTrying === 'on-trial' && crashesAtEveryStart(failed)
          : failed.failures - (before?.failures ?? 0) >=
            TELL_AFTER_FAILED_STARTS
      )
        throw new Error(`${failed.says} ${START_FAILED_ADVICE}`);
      log(`${failed.says} Trying again.`);
    }
    if (Date.now() >= deadline) {
      // Last-attempt-only by design: a mismatch followed by a refused connect
      // re-enables extension. That is correct (the port owner went away, so
      // this child may yet win it) and stays bounded by maxExtensions.
      const supervised = options?.failedStarts !== undefined;
      const extendable =
        lastKind !== null &&
        (SLOW_BOOT_FAILURE_KINDS.has(lastKind) ||
          (supervised && lastKind === 'supervisor-not-serving'));
      if (
        !options?.childAlive ||
        !extendable ||
        (!supervised && extensionsUsed >= maxExtensions) ||
        !options.childAlive()
      ) {
        break;
      }
      extensionsUsed += 1;
      deadline = Date.now() + extensionMs;
      // Somebody at a terminal was told after ten seconds (`awaitReadiness`).
      if (!supervised)
        log(
          `⏳ Startup readiness deadline extended (+${Math.round(extensionMs / 1000)}s, ${extensionsUsed}/${maxExtensions}) for ${url}: child process alive, last failure "${lastFailure}" (${lastKind}) — slow boot under load, not a lost port race`,
        );
      else if (options?.keepTrying)
        log(
          'Station is still starting. Its supervisor ends a start that stands still, so this waits.',
        );
    }
    const remainingMs = deadline - Date.now();
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadlineExceeded = new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          reject(new Error(IDENTITY_REQUEST_TIMEOUT_MESSAGE));
          controller.abort();
        }, remainingMs);
      });
      const response = await Promise.race([
        requestIdentity(url, controller.signal, headers),
        deadlineExceeded,
      ]);
      if (response.ok) {
        const actual = (await Promise.race([
          response.json(),
          deadlineExceeded,
        ])) as Partial<typeof expected>;
        if (matchesStartupIdentity(expected, actual)) {
          const supervisor = options?.supervisor;
          if (
            !supervisor ||
            (await Promise.race([
              confirmAdmittedIdentity(
                supervisor,
                expected,
                url,
                options?.signal
                  ? AbortSignal.any([controller.signal, options.signal])
                  : controller.signal,
                headers,
              ),
              deadlineExceeded,
            ]))
          )
            return;
          lastFailure =
            'supervisor has no matching admitted serving generation';
          lastKind = 'supervisor-not-serving';
        } else {
          lastFailure = 'managed boot identity mismatch';
          lastKind = 'identity-mismatch';
          lastMismatchDetail = describeIdentityMismatch(expected, actual);
        }
      } else {
        lastFailure = `${response.status} ${response.statusText}`.trim();
        lastKind = classifyIdentityWaitStatus(response.status);
      }
    } catch (error) {
      lastFailure = error instanceof Error ? error.message : String(error);
      lastKind = classifyIdentityWaitError(error);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
    // Not ready yet and the child is gone: it never will be (#2805).
    if (options?.childAlive && !options.childAlive()) {
      throw new Error(
        childExitedBeforeReadinessMessage(
          url,
          lastFailure,
          lastKind,
          lastMismatchDetail,
        ),
      );
    }
    const retryDelayMs = Math.min(200, Math.max(0, deadline - Date.now()));
    if (retryDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
  }
  throw new Error(
    `Timed out waiting for ${url} (${lastFailure})${
      lastKind === 'identity-mismatch' ? `: ${lastMismatchDetail}` : ''
    }`,
  );
}

const IDENTITY_TRIPLE_FIELDS = ['sha', 'bootId', 'instanceId'] as const;

/** `sha expected "a", got "b"; …` for each identity field that differed. */
function describeIdentityMismatch(
  expected: { instanceId: string; sha: string; bootId: string },
  actual: Partial<typeof expected>,
): string {
  const show = (value: unknown) => JSON.stringify(value) ?? 'nothing';
  return IDENTITY_TRIPLE_FIELDS.filter(
    (field) => actual[field] !== expected[field],
  )
    .map(
      (field) =>
        `${field} expected ${show(expected[field])}, got ${show(actual[field])}`,
    )
    .join('; ');
}

async function probeIdentityOnce(
  url: string,
  expected: SupervisedBootIdentity,
  timeoutMs = 3_000,
  headers?: Readonly<Record<string, string>>,
): Promise<IdentityProbeOutcome> {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    Math.max(1, Math.floor(timeoutMs)),
  );
  try {
    const response = await requestIdentity(url, controller.signal, headers);
    if (response.status === 401 || response.status === 403)
      return 'http-auth-refused';
    if (!response.ok) return 'unreachable';
    const actual = (await response.json()) as Partial<typeof expected>;
    return actual.instanceId === expected.instanceId &&
      (expected.supervised === true || actual.sha === expected.sha) &&
      actual.bootId === expected.bootId
      ? 'ok'
      : 'identity-mismatch';
  } catch {
    return 'unreachable';
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * The request header a readiness caller uses to state its own deadline to the
 * UI proxy (#263). Repeated as a literal inside `uiRequestHandler`, whose
 * source is serialized into a standalone process where module bindings do not
 * exist; `lifecycle.test.ts` drives both ends with this exact name.
 */
export const READINESS_BUDGET_HEADER = 'x-station-readiness-budget-ms';

/**
 * Most of the caller's deadline, leaving the rest for the proxy to write its
 * answer and the answer to arrive before the caller aborts.
 */
export function readinessBudgetForProbeTimeout(timeoutMs: number): number {
  return Math.max(1, Math.floor(timeoutMs * 0.8));
}

/**
 * Ask the UI child to attest that its exact sibling backend is ready. The UI
 * owns the per-boot credential and compares the backend boot triple before it
 * returns `ready`, so service/status callers do not need to persist or recover
 * that credential from process state.
 */
async function probeBackendReadinessOnce(
  url: string,
  timeoutMs = 3_000,
  headers?: Readonly<Record<string, string>>,
): Promise<IdentityProbeOutcome> {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    Math.max(1, Math.floor(timeoutMs)),
  );
  // #263: tell the UI proxy how long this caller will wait, so its live
  // identity check can use most of it and still answer inside it. Without
  // this the supervisor's 45s confirmation probe got the proxy's fixed budget
  // and could never observe a backend that answers in, say, 20s.
  const budgetHeaders = {
    ...headers,
    [READINESS_BUDGET_HEADER]: String(
      readinessBudgetForProbeTimeout(timeoutMs),
    ),
  };
  try {
    const response = await requestIdentity(
      url,
      controller.signal,
      budgetHeaders,
    );
    if (response.status === 401 || response.status === 403)
      return 'http-auth-refused';
    // A 503 `{ ready: false, status: 'degraded' }` (#263: the backend accepted
    // the connection but did not confirm its identity in time) deliberately
    // stays 'unreachable'. That outcome is defined as "no answer, and not
    // death evidence", which is exactly what degraded is, and the supervisor
    // already decides slow-vs-dead from the socket for it. It must not become
    // 'ok': a wedged event loop is degraded too.
    if (!response.ok) return 'unreachable';
    const readiness = (await response.json()) as {
      ready?: unknown;
      status?: unknown;
    };
    return readiness.ready === true && readiness.status === 'ready'
      ? 'ok'
      : 'unreachable';
  } catch {
    return 'unreachable';
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Single-shot listener probe for slow-vs-dead discrimination (station#1846).
 * Returns false ONLY on a definitive refusal (ECONNREFUSED — nothing is bound
 * to the port — or ECONNRESET during the handshake). Every other failure
 * reports true: a connect timeout means the kernel never rejected the SYN (a
 * bound socket is answered by the kernel even when the owning process is
 * starved), and errors like EADDRNOTAVAIL/EADDRINUSE (local ephemeral-port
 * exhaustion — a busy-host symptom, exactly the #1846 regime) or
 * EHOSTUNREACH/ENETDOWN (route flap to an explicit non-loopback host) say
 * nothing about the child at all. Ambiguity must stay on the
 * tolerate/escalate path; only refusal is death evidence.
 */
function probeTcpListenerOnce(
  host: string,
  port: number,
  timeoutMs = 2_000,
): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port });
    let settled = false;
    const finish = (listening: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(listening);
    };
    socket.setTimeout(Math.max(1, Math.floor(timeoutMs)));
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(true));
    socket.once('error', (error) => {
      const code = (error as NodeJS.ErrnoException).code;
      finish(code !== 'ECONNREFUSED' && code !== 'ECONNRESET');
    });
  });
}

/**
 * Node's fetch may append its own Host field to a caller-supplied Host. The
 * hosted ingress deliberately rejects duplicate Host fields, so use the node
 * HTTP client for these internal exact-host probes. The supervised admission
 * confirmation also uses it without a connection pool.
 */
function requestIdentity(
  url: string,
  signal: AbortSignal,
  headers?: Readonly<Record<string, string>>,
  freshConnection = false,
): Promise<Response> {
  if (!headers?.Host && !freshConnection) {
    return fetch(url, {
      headers: { Accept: 'application/json', ...headers },
      signal,
    });
  }
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      url,
      {
        headers: { Accept: 'application/json', ...headers },
        signal,
        ...(freshConnection ? { agent: false } : {}),
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.once('error', reject);
        response.once('end', () => {
          const responseHeaders = new Headers();
          for (const [name, value] of Object.entries(response.headers)) {
            if (Array.isArray(value))
              responseHeaders.set(name, value.join(', '));
            else if (value !== undefined) responseHeaders.set(name, value);
          }
          resolve(
            new Response(Buffer.concat(chunks), {
              headers: responseHeaders,
              status: response.statusCode ?? 502,
            }),
          );
        });
      },
    );
    request.once('error', reject);
    request.end();
  });
}

/**
 * Read-only process and boot-identity status for one named lifecycle instance.
 *
 * `reclaimStale: false` keeps that description literally true (station#2745).
 * The default still reclaims, because a lifecycle command asking for status is
 * about to act on it; a reporting caller must pass `false` so reading status
 * cannot take a synchronous file-mutation lock.
 */
export async function collectInstanceStatus(
  instanceName: string,
  options: {
    probeTimeoutMs?: number;
    reclaimStale?: boolean;
    /**
     * The instance's home; see `StopOptions.stateHome` (#2675). Required, not
     * optional: a prebuilt archive keeps the record in that home's Station
     * root, and a caller that forgets it silently reads another root (a
     * service installed with --home then never looks ready). `undefined`
     * states "the home a bare command targets".
     */
    projectHome: string | undefined;
  },
): Promise<CollectedInstanceStatus> {
  const instanceId = normalizeInstanceName(instanceName);
  const record = listRunningInstances({
    reclaimStale: options.reclaimStale,
    projectHome: options.projectHome,
  }).find((candidate) => candidate.instanceId === instanceId);
  if (!record) {
    return {
      found: false,
      healthy: false,
      instanceId,
      server: {
        listening: false,
        pid: null,
        probe: 'unreachable',
        reachable: false,
      },
      ui: {
        listening: false,
        pid: null,
        probe: 'unreachable',
        reachable: false,
      },
    };
  }
  const sha = record.build?.sha;
  const bootId = record.bootId;
  if (!sha || !bootId) {
    return {
      bootId,
      found: true,
      healthy: false,
      instanceId,
      server: {
        listening: false,
        pid: record.serverPid,
        probe: 'unreachable',
        reachable: false,
      },
      sha,
      ui: {
        listening: false,
        pid: record.uiPid,
        probe: 'unreachable',
        reachable: false,
      },
    };
  }
  const expected = {
    instanceId,
    sha,
    bootId,
    ...(record.supervised ? { supervised: true } : {}),
  };
  const probeHost =
    record.host === '0.0.0.0' || record.host === '::'
      ? '127.0.0.1'
      : record.host;
  const host = probeHost.includes(':') ? `[${probeHost}]` : probeHost;
  const hostedProbeHeaders = record.hostedProbeAuthority
    ? { Host: record.hostedProbeAuthority }
    : undefined;
  const [serverProbe, uiProbe] = await Promise.all([
    probeBackendReadinessOnce(
      `http://${host}:${record.uiPort}/api/system/readiness`,
      options.probeTimeoutMs,
      hostedProbeHeaders,
    ),
    probeIdentityOnce(
      `http://${host}:${record.uiPort}/__station/identity`,
      expected,
      options.probeTimeoutMs,
      hostedProbeHeaders,
    ),
  ]);
  // The socket check runs only when the HTTP probe failed, so the healthy
  // path stays as cheap as before. It always targets the local child ports
  // directly (never the hosted ingress authority) — the question it answers
  // is whether the local child still holds its listener.
  // Bounded by the caller's probe budget so tightly budgeted callers (the
  // service install readiness poll) are not overrun by the socket check.
  const tcpProbeTimeoutMs = Math.min(2_000, options.probeTimeoutMs ?? 2_000);
  const [serverListening, uiListening] = await Promise.all([
    serverProbe === 'ok'
      ? true
      : probeTcpListenerOnce(probeHost, record.serverPort, tcpProbeTimeoutMs),
    uiProbe === 'ok'
      ? true
      : probeTcpListenerOnce(probeHost, record.uiPort, tcpProbeTimeoutMs),
  ]);
  return {
    bootId,
    found: true,
    ...(record.supervised ? { supervised: true } : {}),
    healthy: serverProbe === 'ok' && uiProbe === 'ok',
    instanceId,
    server: {
      listening: serverListening,
      pid: record.serverPid,
      probe: serverProbe,
      reachable: serverProbe === 'ok',
    },
    sha,
    ui: {
      listening: uiListening,
      pid: record.uiPid,
      probe: uiProbe,
      reachable: uiProbe === 'ok',
    },
  };
}

// Only Station's own report can confirm approvals. Another process can
// answer on the same port, and a slow reply says nothing about the listener.
async function fetchConsentAvailability(
  instanceUrl: string,
  headers: Record<string, string>,
): Promise<
  { status: 'listening'; port: number } | { status: 'unavailable' | 'unknown' }
> {
  let status: 'unavailable' | 'unknown' = 'unknown';
  for (const [attempt, timeout] of [5_000, 2_000].entries()) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 250));
    try {
      const response = await fetch(instanceUrl, {
        headers: { ...headers, Accept: 'application/json' },
        signal: AbortSignal.timeout(timeout),
      });
      if (!response.ok) continue;
      const { consent } = (await response.json()) as {
        consent?: { status?: unknown; port?: unknown };
      };
      if (
        consent?.status === 'listening' &&
        typeof consent.port === 'number' &&
        Number.isInteger(consent.port) &&
        consent.port > 0 &&
        consent.port <= 65_535
      ) {
        return { status: 'listening', port: consent.port };
      }
      if (consent?.status === 'unavailable') status = 'unavailable';
    } catch {
      // Keep any explicit answer if the follow-up read fails.
    }
  }
  return { status };
}

/** Why the started server has no voice, or null when it has, or cannot say. */
async function fetchVoiceProblem(
  url: string,
  headers: Record<string, string>,
): Promise<string | null> {
  try {
    const response = await fetch(url, {
      headers: { ...headers, Accept: 'application/json' },
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return null;
    const { unavailable } = (await response.json()) as {
      unavailable?: { port?: unknown; portInUse?: unknown };
    };
    if (typeof unavailable?.port !== 'number') return null;
    return unavailable.portInUse === true
      ? `Voice isn't available: another program uses port ${unavailable.port}. Station keeps trying, so closing that program is enough.`
      : `Voice isn't available: port ${unavailable.port} could not be opened. Station keeps trying.`;
  } catch {
    return null;
  }
}

/**
 * Runs `start()`'s readiness waits together, and ends the others as soon as
 * one fails (#2805): a server that exited during startup must fail `start`
 * now, not after every sibling wait (the UI identity, say) has run
 * out its own deadline and kept the CLI's event loop alive meanwhile.
 */
export async function awaitReadiness(
  waits: ReadonlyArray<(signal: AbortSignal) => Promise<unknown>>,
  /**
   * Somebody waits at a terminal: says so once when it takes longer, and
   * Ctrl+C ends the wait, so the caller stops the Station it started. Its
   * programs run detached and would otherwise go on starting unseen. A second
   * Ctrl+C meets no listener and ends this command at once.
   */
  attended?: { log: (line: string) => void },
  /** The service that started it ends: nothing waits for it any more. */
  ends?: AbortSignal,
): Promise<void> {
  const readiness = new AbortController();
  let interrupt = () => {};
  const interrupted = new Promise<never>((_, reject) => {
    interrupt = () => reject(new StartInterruptedError());
  });
  const slow = attended
    ? setTimeout(() => attended.log(SLOW_START_NOTICE), SLOW_START_NOTICE_MS)
    : undefined;
  if (attended)
    for (const signal of STOP_SIGNALS) process.once(signal, interrupt);
  if (ends?.aborted) interrupt();
  else ends?.addEventListener('abort', interrupt, { once: true });
  try {
    // Promise.all settles on the first rejection; the others are then told
    // to stop (their later rejections are already handled by Promise.all).
    await Promise.race([
      Promise.all(waits.map((wait) => wait(readiness.signal))),
      interrupted,
    ]);
  } finally {
    readiness.abort();
    clearTimeout(slow);
    for (const signal of STOP_SIGNALS) process.off(signal, interrupt);
    ends?.removeEventListener('abort', interrupt);
  }
}

/** A supervisor drains for up to 30 s; the orderly stop takes over after that. */
const END_STARTED_MS = 35_000;

/**
 * Asks both at once and waits until they have ended, without a listener for
 * signals: a second Ctrl+C ends this command, and they end all the same.
 */
async function endStartedPrograms(
  pids: ReadonlyArray<number | undefined>,
): Promise<void> {
  const signal = (pid: number | undefined, what: NodeJS.Signals | 0) => {
    try {
      return pid !== undefined && process.kill(pid, what);
    } catch {
      return false;
    }
  };
  for (const pid of pids) signal(pid, 'SIGTERM');
  const until = Date.now() + END_STARTED_MS;
  while (pids.some((pid) => signal(pid, 0)) && Date.now() < until)
    await new Promise((resolve) => setTimeout(resolve, 100));
}

const STOP_SIGNALS = ['SIGINT', 'SIGTERM'] as const;
/** An unloaded start takes about 5.5 s. */
const SLOW_START_NOTICE_MS = 10_000;
const SLOW_START_NOTICE =
  '⏳ Station is still starting. On a slow computer this can take a few minutes. Ctrl+C stops it.';

class StartInterruptedError extends Error {
  constructor() {
    super('Stopped before Station had started.');
    this.name = 'StartInterruptedError';
  }
}

/** How much of a server log's end `lastFatalServerLogLine` reads. */
const FATAL_LOG_TAIL_BYTES = 64 * 1024;
const LIFECYCLE_START_HEADER = /^--- \S+ station lifecycle start /;
// `Error: STATION_HOME_RESET_REQUIRED: …`, `Error: listen EADDRINUSE …`,
// `TypeError: …`: the first line of an uncaught error a failed boot prints.
const FATAL_LOG_LINE =
  /^(?:Uncaught )?(?:[A-Za-z]*Error|[A-Z][A-Z0-9_]{3,}): \S/;
const LOG_LEVEL_FATAL_LINE = /\b(?:FATAL|ERROR)\b.*\(station\)/;
/** ANSI colour codes (ESC [ … m) the server's pretty logger writes. */
const ANSI_ESCAPE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

/**
 * The last fatal-looking line the managed server wrote to `logFile` since this
 * start's header, or null when there is none or the log is unreadable. A
 * server that exits before it listens leaves its cause only there, and the
 * start failure used to say nothing about it (#4382).
 */
export function lastFatalServerLogLine(logFile: string): string | null {
  let text: string;
  try {
    const fd = openSync(logFile, fsConstants.O_RDONLY);
    try {
      const { size } = fstatSync(fd);
      const length = Math.min(size, FATAL_LOG_TAIL_BYTES);
      const buffer = Buffer.alloc(length);
      readSync(fd, buffer, 0, length, size - length);
      text = buffer.toString('utf8');
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(ANSI_ESCAPE, ''));
  let from = 0;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (LIFECYCLE_START_HEADER.test(lines[index])) {
      from = index + 1;
      break;
    }
  }
  // A fail-closed refusal names its own cause; a later generic logger line
  // (`FATAL … (station)`) must not hide it. The server writes the refusal
  // as its own line, then the logger repeats it with paths redacted, so a
  // line that starts with the marker wins over a later copy inside one.
  const marker = `${MANAGED_POLICY_INVALID_MARKER}:`;
  for (const own of [true, false]) {
    for (let index = lines.length - 1; index >= from; index -= 1) {
      const text = lines[index].trimStart();
      const at = own
        ? text.startsWith(marker)
          ? 0
          : -1
        : text.indexOf(marker);
      if (at >= 0) {
        const line = text.slice(at).trim();
        return line.length > 500 ? `${line.slice(0, 500)}…` : line;
      }
    }
  }
  for (let index = lines.length - 1; index >= from; index -= 1) {
    const line = lines[index].trim();
    if (FATAL_LOG_LINE.test(line) || LOG_LEVEL_FATAL_LINE.test(line)) {
      return line.length > 500 ? `${line.slice(0, 500)}…` : line;
    }
  }
  return null;
}

/**
 * What a failed start adds after its own message: the server's last fatal
 * log line, when there is one, and where the log is (#4382).
 */
export function serverStartFailureContext(logFile: string): string[] {
  const fatal = lastFatalServerLogLine(logFile);
  return [
    ...(fatal ? [`Last server error: ${fatal}`] : []),
    `Server log: ${logFile}`,
  ];
}

export async function start(requested: StartOptions = {}): Promise<void> {
  // First of all: the instance is named after its ports, its build after it.
  const opts = requested.chooseFreePorts
    ? {
        ...requested,
        ...(await freeStationPorts(
          requested,
          listRunningInstances({
            projectHome: resolveLifecycleHomeTarget({
              baseDir: requested.baseDir,
            }).projectHome,
          }).flatMap(getReservedPorts),
        )),
      }
    : requested;
  // `service run` starts here without passing the `start` or `dev` handler.
  refuseStrandsRuntimeEnvironment(process.env);
  const { build, force, watch } = opts;
  if (watch && build) {
    throw new Error(
      '--watch runs from source and builds nothing; --build does not apply.',
    );
  }
  // Watch mode serves the UI from Vite, which Station documents as
  // loopback-only (development.md), so it defaults to and requires loopback.
  // #4515: a managed policy Station cannot enforce refuses the start here,
  // before a server or UI host is spawned, with the loader `station policy
  // check` uses (settings schema included). Leaving it to the server left
  // the UI host listening, on every interface by default, for the whole
  // refused start.
  let installedPolicy: LoadedManagedPolicy | null;
  try {
    installedPolicy = loadInstalledManagedPolicyChecked();
  } catch (error) {
    if (!(error instanceof ManagedPolicyInvalidError)) throw error;
    // The marker line, as the server prints it: the desktop sidecar and the
    // failed-start report key on a line that starts with it.
    console.error(error.message);
    process.exitCode = 1;
    return;
  }
  // #4519: under a managed policy without `remote` clients, the server
  // refuses a non-loopback host, so default to loopback and say why here.
  const remoteLimit = installedRemoteClientsLimit(() => installedPolicy);
  const host = normalizeLifecycleHost(
    opts.host ?? (watch || remoteLimit ? '127.0.0.1' : undefined),
  );
  if (remoteLimit && !isLoopbackHost(host)) {
    throw new Error(
      `${managedRemoteClientsDenial(remoteLimit)} Station listens only on this computer; --host=${host} is not supported.`,
    );
  }
  // The child's STATION_HOST is this launcher's host, so an inherited one
  // would be dropped without a word; under the limit it is refused.
  assertManagedInheritedStationHost(remoteLimit);
  if (watch && !isLoopbackHost(host)) {
    throw new Error(
      `--watch serves the Vite dev server, which is loopback-only; --host=${host} is not supported.`,
    );
  }
  const {
    serverPort,
    uiPort,
    consentPort,
    projectHome,
    homeSource,
    instanceId,
    statePath,
  } = resolveStartTarget(opts);
  const hasExplicitLogFile = opts.logFile !== undefined;
  if (hasExplicitLogFile && !isAbsolute(opts.logFile!)) {
    throw new Error('Explicit log path must be absolute');
  }
  let logFile = resolve(
    opts.logFile ?? join(projectHome, 'logs', `station-${instanceId}.log`),
  );
  validateLifecyclePorts(serverPort, uiPort, consentPort);
  askWhoseDataFolder(projectHome);
  // Before a build, which can take minutes.
  refuseDriveWithoutRights(projectHome);
  for (const [label, file] of [
    ['lifecycle journal', opts.lifecycleJournal],
    ['readiness file', opts.readinessFile],
  ] as const) {
    if (!file) continue;
    if (!isAbsolute(file)) throw new Error(`${label} path must be absolute`);
    const relation = relative(resolve(projectHome), resolve(file));
    if (
      relation === '' ||
      (!relation.startsWith('..') && !isAbsolute(relation))
    ) {
      throw new Error(`${label} must remain outside STATION_HOME`);
    }
  }
  const normalizedSelector = normalizeSelector({ instanceId });
  // Deployment configuration is parsed before either child process starts.
  const hostedTenantRegistry = loadHostedTenantRegistryForLifecycle();
  const hostedProbeAuthority = hostedTenantRegistry?.tenants[0]?.authority;
  const hostedProbeHeaders = hostedProbeAuthority
    ? { Host: hostedProbeAuthority }
    : undefined;
  let runningMatch = ensureSingleMatch(
    listRunningInstances({ projectHome }).filter((record) =>
      matchesSelector(record, normalizedSelector),
    ),
    'start',
  );
  // A record whose UI listener outlived its core server is not running: it
  // would answer "Already running" while nothing serves the API (#4002).
  // Stop what remains, which also frees its ports, and start it afresh.
  if (runningMatch && !isInstanceServerAlive(runningMatch)) {
    console.log(
      `Instance ${runningMatch.instanceId}: server not running (pid ${runningMatch.serverPid ?? 'unrecorded'}); restarting`,
    );
    stopRecord(runningMatch, false, 'recovery');
    runningMatch = null;
  }
  // One data folder, one running Station. The supervisor takes the lock and
  // has the last word; a Station from before that lock is in the registry.
  if (
    !runningMatch &&
    (opts.homeIsTaken
      ? opts.homeIsTaken()
      : homeIsLocked(projectHome) || stationRunningOn(projectHome))
  )
    throw new Error(describeHomeInUse(projectHome, homeSource === 'default'));

  // The home schema gate runs below, before the log directory and the
  // instance record are written (#1570 review; supersedes the earlier
  // pre-mkdir call from #1567).
  const buildPaths = resolveBuildPaths(instanceId);
  const needsBuild = !watch && (Boolean(build) || !isInstalled(instanceId));
  const warnStale = () => {
    if (!watch) warnIfBuildStale(buildPaths);
  };

  assertNoPortConflicts(
    instanceId,
    projectHome,
    serverPort,
    uiPort,
    consentPort,
  );
  if (needsBuild) {
    await buildApplication(opts);
    if (runningMatch) {
      notifyBuildUpdated(runningMatch.serverPort);
      stopRecord(runningMatch, false, 'promotion');
    }
  } else if (runningMatch) {
    if (!force) {
      warnStale();
      console.log(
        `✓ Already running\n  UI:   http://localhost:${runningMatch.uiPort}\n  Stop: ${renderStopCommand(runningMatch.instanceId, projectHome, homeSource)}`,
      );
      if (typeof runningMatch.serverPid === 'number') {
        // Idempotent refresh: heals an instance started before the CLI was a
        // registry producer, and one whose original write failed. Same-pid
        // re-upsert of our own entry; anything foreign is declined by the
        // ownership guards inside.
        registerStartInHomeRegistry(
          runningMatch.instanceId,
          projectHome,
          runningMatch.serverPort,
          runningMatch.uiPort,
          runningMatch.serverPid,
          runningMatch.consentPort,
          runningMatch.host,
        );
      }
      return;
    }
    console.log('Restarting instance (reusing existing build)...');
    warnStale();
    stopRecord(runningMatch, false, opts.intent ?? 'operator_stop');
    if (opts.rotateLogOnRestart && logFile && existsSync(logFile)) {
      const previousLog = `${logFile}.previous`;
      if (existsSync(previousLog)) unlinkSync(previousLog);
      renameSync(logFile, previousLog);
    }
  } else {
    warnStale();
  }

  announceHome(projectHome, homeSource);

  let serverStdio: any = 'ignore';
  let logDescriptor: number | null = null;
  let nativeLog: ReturnType<typeof openWindowsPrivateFile> | undefined;
  const requestedLogDirectory = dirname(logFile);
  const homeRelation = relative(resolve(projectHome), requestedLogDirectory);
  const logDirectoryIsInsideHome =
    homeRelation === '' ||
    (!homeRelation.startsWith('..') && !isAbsolute(homeRelation));
  const logDirectoryExisted = existsSync(requestedLogDirectory);
  if (hasExplicitLogFile && !logDirectoryExisted && !logDirectoryIsInsideHome) {
    throw new Error(
      'Explicit log directory outside STATION_HOME must already exist',
    );
  }

  // An empty home directory is gate-safe scaffolding, and the recursive
  // mkdir must come first: the gate requires the home's parent to exist, and
  // a custom --base path may have a multi-level missing ancestor chain.
  createPrivateDirectorySync(projectHome);
  // Writing logs/ into a home the server has not gated yet would make a
  // brand-new home fail the #1560 schema gate on first boot (#1570). So would
  // the instance record a prebuilt archive keeps in `<home>/state/<channel>`
  // for a home that is its own Station root (`--temp-home`, `--home=<dir>`),
  // whatever the log location (#4381). The CLI ships in lockstep with the
  // server, so running the same gate here either bootstraps the marker or
  // fails closed with the server's exact error — before anything is written
  // or spawned.
  ensureStationHomeSchemaSync(projectHome);

  let logDirectory = requestedLogDirectory;
  if (logDirectoryIsInsideHome) {
    let current = resolve(projectHome);
    for (const segment of homeRelation.split(/[\\/]+/).filter(Boolean)) {
      current = join(current, segment);
      if (existsSync(current)) {
        const info = lstatSync(current);
        if (!info.isDirectory() || info.isSymbolicLink()) {
          throw new Error(
            `Log directory ancestor must be a directory: ${current}`,
          );
        }
      } else {
        mkdirSync(current, { mode: 0o700 });
      }
    }
    logDirectory = current;
  } else {
    const requestedInfo = lstatSync(requestedLogDirectory);
    if (!requestedInfo.isDirectory() || requestedInfo.isSymbolicLink()) {
      throw new Error(
        `Log directory must be a directory: ${requestedLogDirectory}`,
      );
    }
    logDirectory = realpathSync(requestedLogDirectory);
    logFile = join(logDirectory, basename(logFile));
  }

  const directoryInfo = lstatSync(logDirectory);
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) {
    throw new Error(`Log directory must be a directory: ${logDirectory}`);
  }
  if (
    typeof process.getuid === 'function' &&
    directoryInfo.uid !== process.getuid()
  ) {
    throw new Error(
      `Log directory must be owned by the current user: ${logDirectory}`,
    );
  }
  if (!hasExplicitLogFile || !logDirectoryExisted) {
    if (process.platform === 'win32') {
      hardenWindowsPathsTrusted(runWindowsTrustCommand, [
        { kind: 'directory', path: logDirectory },
      ]);
    } else {
      chmodSync(logDirectory, 0o700);
    }
  }
  if (existsSync(logFile)) {
    const info = lstatSync(logFile);
    if (!info.isFile() || info.isSymbolicLink()) {
      throw new Error(`Log path must be a regular file: ${logFile}`);
    }
    if (typeof process.getuid === 'function' && info.uid !== process.getuid()) {
      throw new Error(`Log path must be owned by the current user: ${logFile}`);
    }
  }
  try {
    if (process.platform === 'win32') {
      nativeLog = openWindowsPrivateFile(logFile, 'log', true);
      logDescriptor = nativeLog.fileDescriptor();
    } else {
      logDescriptor = openSync(
        logFile,
        fsConstants.O_APPEND |
          fsConstants.O_CREAT |
          fsConstants.O_WRONLY |
          (fsConstants.O_NOFOLLOW ?? 0),
        0o600,
      );
    }
    const openedInfo = fstatSync(logDescriptor);
    if (!openedInfo.isFile())
      throw new Error(`Log path must be a regular file: ${logFile}`);
    if (
      typeof process.getuid === 'function' &&
      openedInfo.uid !== process.getuid()
    ) {
      throw new Error(`Log path must be owned by the current user: ${logFile}`);
    }
    if (process.platform !== 'win32') fchmodSync(logDescriptor, 0o600);
    serverStdio = ['ignore', logDescriptor, logDescriptor];
  } catch (error) {
    if (nativeLog) nativeLog.close();
    else if (logDescriptor !== null) closeSync(logDescriptor);
    nativeLog = undefined;
    logDescriptor = null;
    throw error;
  }

  const serverEnv: Record<string, string> = {
    ...(process.env as Record<string, string>),
    PORT: String(serverPort),
    // Root the child at the home this spawn actually chose. A bare
    // `resolveStationRoot()` reads only ambient env, and `--home`, `--base`
    // and `--temp-home` never write to `process.env` — so it returned
    // `~/.station` while STATION_HOME below named an isolated directory,
    // handing the child an explicit root it does not own.
    //
    // `spawnedStationRoot` returns undefined for a self-rooted home, and the
    // key is then dropped rather than spelled out: the child's admission guard
    // reads an explicit `STATION_ROOT` equal to `STATION_HOME` as a home
    // swallowing a foreign root and refuses to boot. The child derives the
    // identical root from STATION_HOME alone.
    STATION_HOME: projectHome,
    // Resolved from the CLI flag/default decision, never inherited. Runtime
    // test seams may trust `--temp-home` only through this spawn-owned fact.
    STATION_HOME_SOURCE: homeSource,
    STATION_INSTANCE_ID: instanceId,
    STATION_INSTANCE_STATE_PATH: statePath,
    STATION_HOST: host,
    STATION_SHELL_SAFE_MODE: opts.safeMode ? '1' : '0',
    // The sibling UI listener's port. The server never binds it, but a
    // `tailscale serve` mapping published for this Station usually targets
    // the UI proxy rather than the API, so the API needs it to recognise
    // that mapping as its own when resolving a pairing endpoint
    // (station#3379 follow-up).
    STATION_UI_PORT: String(uiPort),
    // The consent listener's port (station#3677). The runtime defaults to
    // PORT + 3 when unset; the CLI always passes the resolved value so an
    // explicit --consent-port survives to the process that binds it.
    STATION_CONSENT_PORT: String(consentPort),
  };
  // Set or removed, never left to the inherited value: an ambient
  // `STATION_ROOT` that this spawn's home does not belong under would
  // otherwise survive the spread.
  const spawnRoot = spawnedStationRoot(projectHome, process.env);
  if (spawnRoot) serverEnv.STATION_ROOT = spawnRoot;
  else delete serverEnv.STATION_ROOT;
  // This marker is a capability for precisely the server spawn governed by
  // service-run. Never inherit it through a server-initiated lifecycle call.
  delete serverEnv.STATION_SUPERVISOR_PID;
  // The unit's "you run under the service" marker (set by the launchd/systemd
  // unit, inherited through service-run) belongs to the supervised spawn only,
  // like the PID above: a plain `station start` from a terminal inside a
  // service-managed Station is not service-managed, and reading it as such
  // makes that server refuse its own core update (#2674).
  const serviceManaged = serverEnv.STATION_SERVICE_MANAGED;
  delete serverEnv.STATION_SERVICE_MANAGED;
  // The fixed launcher's context (#2675 D) likewise: it tells the server
  // which install's update requests it may queue, which only the server the
  // launcher's own child supervises may.
  const serviceLauncher = serverEnv[SERVICE_LAUNCHER_ENV];
  delete serverEnv[SERVICE_LAUNCHER_ENV];
  // The desktop addresses this to its own sidecar; a server started from a
  // desktop terminal must still log to its stdout log file (#2327).
  delete serverEnv.STATION_STDOUT_LOGS;
  delete serverEnv.STATION_STDOUT_HANDSHAKE;
  // The desktop asks its sidecar to publish its own discovery record; this
  // launcher publishes for the process it starts (below) instead.
  delete serverEnv[PUBLISH_ACTIVE_LOCAL_ENV];
  const internalApiToken = randomBytes(32).toString('base64url');
  const uiBootstrapToken = randomBytes(32).toString('base64url');
  serverEnv.STATION_INTERNAL_API_TOKEN = internalApiToken;
  serverEnv.STATION_UI_BOOTSTRAP_TOKEN = uiBootstrapToken;
  serverEnv.ALLOWED_ORIGINS = [
    ...new Set([
      ...(serverEnv.ALLOWED_ORIGINS ?? '')
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean),
      // Persisted service-manifest origins arrive here as start options via
      // the generated unit's --allowed-origin args (#1672).
      ...(opts.allowedOrigins ?? []),
      `http://localhost:${uiPort}`,
      `http://127.0.0.1:${uiPort}`,
      `http://[::1]:${uiPort}`,
      ...(host && host !== '0.0.0.0' && host !== '::'
        ? [`http://${host}:${uiPort}`, `https://${host}:${uiPort}`]
        : []),
    ]),
  ].join(',');
  // Nothing is built in watch mode, so there is no manifest to read; the
  // server's identity route refuses a start without a full git SHA, so the
  // source HEAD at launch stands in. It does not follow later edits.
  const buildManifest = watch
    ? resolveSourceBuildManifest()
    : readBuildManifest(instanceId);
  const bootId = randomUUID();
  serverEnv.STATION_BUILD_SHA = buildManifest?.sha ?? 'unknown';
  serverEnv.STATION_BUILD_BRANCH = buildManifest?.branch ?? 'unknown';
  serverEnv.STATION_BUILD_BUILT_AT = buildManifest?.builtAt ?? 'unknown';
  serverEnv.STATION_BOOT_ID = bootId;
  // Only this spawn may carry a launcher's birth, like the pid below.
  delete serverEnv.STATION_SUPERVISOR_BIRTH;
  if (opts.supervisorPid !== undefined) {
    serverEnv.STATION_SUPERVISOR_PID = String(opts.supervisorPid);
    if (serviceManaged === '1') serverEnv.STATION_SERVICE_MANAGED = '1';
    if (serviceLauncher) serverEnv[SERVICE_LAUNCHER_ENV] = serviceLauncher;
  }
  if (opts.lifecycleJournal) {
    serverEnv.STATION_LIFECYCLE_JOURNAL = opts.lifecycleJournal;
  }
  serverEnv.STATION_LOG_FILE = logFile;

  const watchPlan = watch
    ? planWatchChildren({
        nodeExecPath: process.execPath,
        codeRoot: CWD,
        serverPort,
        uiPort,
        host,
        poll: process.env.STATION_DEV_WATCH_POLL === '1',
      })
    : undefined;
  // The supervisor, when this start runs one, is the process spawned here:
  // it forks the core server and owns the instance from now on.
  const launch = planServerLaunch({
    serverDir: join(CWD, buildPaths.server),
    entry: join(CWD, buildPaths.server, SERVER_ENTRY_FILENAME),
    projectHome,
    instanceId,
    codeRoot: CWD,
    watch: Boolean(watch),
    lifecycleJournal: opts.lifecycleJournal,
    exitWithLauncher: opts.supervisorPid !== undefined,
    env: process.env,
  });
  // Under a launcher that supervises this start (`station service run`), the
  // supervisor and the UI listener each get an IPC channel to it and exit
  // when it closes: the OS closes it when the launcher exits, however it
  // exits. A plain `station start` exits at once, so its children get none.
  const withLauncherChannel = (stdio: StdioOptions): StdioOptions => {
    if (opts.supervisorPid === undefined) return stdio;
    const streams = typeof stdio === 'string' ? [stdio, stdio, stdio] : stdio;
    return [...streams, 'ipc'];
  };
  if (!launch.supervised && launch.notice) console.error(launch.notice);
  // A direct server's parent watchdog proves its launcher gone by the
  // launcher's start fingerprint. Without it the watchdog falls back to the
  // parent pid, which Windows keeps after the parent exits, so a direct
  // server there outlived a killed `service run` and held its ports.
  if (!launch.supervised && opts.supervisorPid !== undefined) {
    const launcherBirth = opts.supervisorBirth?.() ?? null;
    if (launcherBirth) serverEnv.STATION_SUPERVISOR_BIRTH = launcherBirth;
  }
  // An operator's opt-out applies to this start, not to the server's own
  // children (a server-initiated start is not this operator's).
  delete serverEnv[DIRECT_LAUNCH_ENV];
  let serverProc: ReturnType<typeof spawn>;
  try {
    serverProc = spawn(
      watchPlan?.server.command ?? process.execPath,
      watchPlan?.server.args ??
        (launch.supervised
          ? launch.args
          : [`${buildPaths.server}/${SERVER_ENTRY_FILENAME}`]),
      {
        cwd: CWD,
        // The direct core keeps its own parent watchdog
        // (STATION_SUPERVISOR_PID): an IPC channel would read as supervision.
        stdio:
          launch.supervised && !watchPlan
            ? withLauncherChannel(serverStdio)
            : serverStdio,
        detached: true,
        windowsHide: true,
        env: watchPlan ? { ...serverEnv, ...watchPlan.server.env } : serverEnv,
      },
    );
    if (logDescriptor !== null) {
      writeSync(
        logDescriptor,
        `\n--- ${new Date().toISOString()} station lifecycle start instance=${instanceId} build=${serverEnv.STATION_BUILD_SHA} pid=${serverProc.pid ?? 'unknown'}${launch.supervised ? ' supervised' : ''} ---\n`,
      );
    }
  } finally {
    if (nativeLog) nativeLog.close();
    else if (logDescriptor !== null) closeSync(logDescriptor);
  }
  let uiProc: ReturnType<typeof spawn> | undefined;
  let generation: InstanceStateRecord;
  try {
    serverProc.unref();
    // Only a launcher's own start has a channel to its supervisor.
    if (opts.onStartProgress)
      serverProc.on('message', (message) => {
        const { type, limitMs, at } = (message ??
          {}) as Partial<StartProgressMessage>;
        if (type === 'start.progress') opts.onStartProgress?.(limitMs, at);
      });
    // The channel exists only to close when this process exits.
    serverProc.channel?.unref();
    if (opts.lifecycleJournal && serverProc.pid) {
      appendLifecycleEvent(opts.lifecycleJournal, {
        instanceId,
        sha: buildManifest?.sha ?? 'unknown',
        bootId,
        pid: serverProc.pid,
        type: 'started',
        sender: 'unknown',
        timestamp: new Date().toISOString(),
      });
    }

    // Only inject an absolute API base into index.html when explicitly
    // overridden — with no override, the client's own same-origin fallback
    // (`window.location.origin`) resolves correctly for localhost, a LAN/
    // tailnet host, or a single-origin HTTPS reverse proxy. `upstreamPort` is
    // always passed so the UI server's reverse proxy (see `uiRequestHandler`)
    // knows where to forward backend calls regardless of the override.
    const apiBaseOverride = process.env.STATION_API_BASE || undefined;
    const uiLogDescriptor = watchPlan
      ? openSync(
          logFile,
          fsConstants.O_APPEND |
            fsConstants.O_WRONLY |
            (fsConstants.O_NOFOLLOW ?? 0),
        )
      : null;
    const launcher = readServiceLauncherContext();
    // The production listener reads its source from stdin (`node -`), not
    // `-e`: the serialized script is ~32k characters, and Windows refuses a
    // command line over 32,767 (CreateProcess -> `spawn ENAMETOOLONG`) once
    // the install path is longer than a few dozen characters.
    const uiScript = watchPlan
      ? null
      : buildUiServerScript({
          uiDir: join(CWD, buildPaths.ui),
          apiBaseOverride,
          upstreamPort: serverPort,
          uiPort,
          host,
          readinessFile: opts.readinessFile,
          ...(launch.supervised
            ? {
                startRecordFile: startRecordPath(
                  supervisorRunDir(projectHome),
                  instanceId,
                ),
              }
            : {}),
          ...(launcher
            ? {
                updateRecord: {
                  file: serviceUpdatePaths(launcher.installRoot).state,
                  ...(launcher.updateId ? { id: launcher.updateId } : {}),
                },
              }
            : {}),
          identity: {
            instanceId,
            sha: buildManifest?.sha ?? 'unknown',
            bootId,
            ...(launch.supervised ? { supervised: true } : {}),
          },
          exitWithLauncher: opts.supervisorPid !== undefined,
          hostedTenantAuthorities: hostedTenantRegistry
            ? { ...hostedTenantRegistry.authorityToTenant }
            : undefined,
        });
    uiProc = spawn(
      watchPlan?.ui.command ?? process.execPath,
      watchPlan?.ui.args ?? ['-'],
      {
        cwd: CWD,
        // Vite's log (HMR updates, proxy errors) is the dev loop's feedback;
        // the production UI listener has none and stays silent.
        stdio: withLauncherChannel(
          uiLogDescriptor === null
            ? ['pipe', 'ignore', 'ignore']
            : ['ignore', uiLogDescriptor, uiLogDescriptor],
        ),
        detached: true,
        windowsHide: true,
        env: (() => {
          const uiEnv: Record<string, string> = {
            ...(process.env as Record<string, string>),
            STATION_INTERNAL_API_TOKEN: internalApiToken,
            // Read by `vite.config.ts` in watch mode only; the production UI
            // listener is handed these as script arguments instead.
            ...(watchPlan
              ? {
                  ...watchPlan.ui.env,
                  STATION_INSTANCE_ID: instanceId,
                  STATION_BUILD_SHA: buildManifest?.sha ?? 'unknown',
                  STATION_BOOT_ID: bootId,
                }
              : {}),
          };
          // The UI child is never supervised by the server's parent watchdog.
          delete uiEnv.STATION_SUPERVISOR_PID;
          delete uiEnv.STATION_SUPERVISOR_BIRTH;
          delete uiEnv.STATION_SERVICE_MANAGED;
          delete uiEnv[SERVICE_LAUNCHER_ENV];
          return uiEnv;
        })(),
      },
    );
    if (uiLogDescriptor !== null) closeSync(uiLogDescriptor);
    if (uiScript !== null && uiProc.stdin) {
      // A listener that dies before reading surfaces through readiness.
      uiProc.stdin.on('error', () => {});
      uiProc.stdin.end(uiScript);
    }
    uiProc.unref();
    uiProc.channel?.unref();

    const serverFingerprint = serverProc.pid
      ? captureStableProcessFingerprint(serverProc.pid)
      : null;
    const uiFingerprint = uiProc.pid
      ? captureStableProcessFingerprint(uiProc.pid)
      : null;
    if (opts.lifecycleJournal && (!serverFingerprint || !uiFingerprint)) {
      throw new Error(
        'Managed start could not capture authenticated process fingerprints',
      );
    }

    generation = {
      instanceId,
      bootId,
      serverPid: serverProc.pid ?? null,
      serverFingerprint: serverFingerprint ?? undefined,
      uiPid: uiProc.pid ?? null,
      uiFingerprint: uiFingerprint ?? undefined,
      serverPort,
      consentPort,
      uiPort,
      baseDir: projectHome,
      build: buildManifest,
      homeSource,
      host,
      startedAt: new Date().toISOString(),
      cwd: CWD,
      statePath,
      lifecycleJournal: opts.lifecycleJournal,
      logFile,
      readinessFile: opts.readinessFile,
      hostedProbeAuthority,
      ...(launch.supervised ? { supervised: true } : {}),
    };
    writeInstanceState(generation);
    opts.onSpawned?.(generation);
  } catch (error) {
    for (const child of [uiProc, serverProc]) {
      try {
        child?.kill('SIGTERM');
      } catch {
        // Best-effort rollback before the instance record is available.
      }
    }
    throw error;
  }

  try {
    process.kill(serverProc.pid!, 0);
    process.kill(uiProc.pid!, 0);
    const healthHost = hostForUrl(host);
    const readinessHeaders = {
      ...hostedProbeHeaders,
      [INTERNAL_API_TOKEN_HEADER]: internalApiToken,
      [INTERNAL_PROXY_CALLER_HEADER]: 'local',
    };
    // #2646: the readiness waits pass `childAlive` so a slow boot on a loaded
    // host extends the deadline (bounded, logged) instead of killing a healthy
    // child — while an identity mismatch (lost port race) still fails at the
    // base deadline.
    const childAliveProbe = (pid: number | undefined) => () => {
      if (!pid) return false;
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM';
      }
    };
    // The service has its own handling of a stop, and nobody at a terminal.
    const attended = opts.supervisorPid === undefined;
    const waits: Parameters<typeof awaitReadiness>[0] = [
      (signal) =>
        waitForIdentity(
          hostedProbeAuthority
            ? `http://${healthHost}:${uiPort}/api/system/identity`
            : host === '0.0.0.0'
              ? `http://${healthHost}:${serverPort}/api/system/identity`
              : `${activeLocalApiBase(host, serverPort)}/api/system/identity`,
          { instanceId, sha: serverEnv.STATION_BUILD_SHA, bootId },
          STARTUP_READINESS_TIMEOUT_MS,
          readinessHeaders,
          {
            childAlive: childAliveProbe(serverProc.pid),
            signal,
            ...(launch.supervised
              ? {
                  keepTrying:
                    opts.supervisorPid !== undefined &&
                    (opts.onTrial ? 'on-trial' : true),
                  ...(opts.onFailedStart
                    ? { onFailedStart: opts.onFailedStart }
                    : {}),
                  failedStarts: () =>
                    readStartRecord(
                      supervisorRunDir(generation.baseDir),
                      generation.instanceId,
                    ),
                  supervisor: {
                    target: supervisorTarget(generation),
                    pid: serverProc.pid!,
                    port: serverPort,
                  },
                }
              : {}),
          },
        ),
      // station#1177 (review MED): the UI wait must validate the SAME boot
      // identity as the server wait — a competing instance's UI answering
      // 200 here let a lost port race look like a successful start. The
      // expected sha mirrors EXACTLY what buildUiServerScript was handed
      // above (`buildManifest?.sha ?? 'unknown'`), not the server env —
      // the two can legitimately differ in harness boots.
      (signal) =>
        waitForIdentity(
          `http://${healthHost}:${uiPort}/__station/identity`,
          {
            instanceId,
            sha: buildManifest?.sha ?? 'unknown',
            bootId,
          },
          STARTUP_READINESS_TIMEOUT_MS,
          hostedProbeHeaders,
          { childAlive: childAliveProbe(uiProc.pid), signal },
        ),
    ];
    await awaitReadiness(
      waits,
      attended ? { log: console.log } : undefined,
      opts.ends,
    );
    // Answering once is not staying up: a server that ended since would be
    // reported as started.
    if (!childAliveProbe(serverProc.pid)())
      throw new Error('Station started, but its server ended right away.');
    if (
      installedPolicy?.summary.limits.telemetry !== false &&
      ['', '0', undefined].includes(serverEnv.DO_NOT_TRACK) &&
      !['off', 'lite', 'full'].includes(
        serverEnv.STATION_TELEMETRY_TIER?.trim() ?? '',
      )
    ) {
      let hasSavedChoices = false;
      // A usage-sharing choice that did not finish is undone by the server on
      // its next start, so what it saved does not count as a choice yet: while
      // its journal stands (anything but a clear absence) the notice is
      // printed. The server's own stderr goes to the instance log, never to
      // this terminal.
      let choiceUnfinished = false;
      try {
        statSync(join(projectHome, 'config', 'telemetry-consent-pending.json'));
        choiceUnfinished = true;
      } catch (error) {
        choiceUnfinished = (error as NodeJS.ErrnoException)?.code !== 'ENOENT';
      }
      try {
        const config = JSON.parse(
          readFileSync(join(projectHome, 'config', 'app.json'), 'utf8'),
        );
        let daily: unknown;
        try {
          daily = JSON.parse(
            readFileSync(
              join(projectHome, 'config', 'telemetry-daily.json'),
              'utf8',
            ),
          );
        } catch {
          // No receipts yet, so no yes from under earlier words either.
        }
        // A yes given under earlier words is asked about once more; the server
        // may not have taken it back out of the settings yet.
        const answered = (
          publisher: 'kontour' | 'operator',
          choice: unknown,
        ): boolean =>
          choice !== undefined &&
          (choice === 'off' || !agreedToEarlierLiteWording(daily, publisher));
        const legacy =
          typeof config.telemetryEnabled === 'boolean'
            ? config.telemetryEnabled
              ? 'lite'
              : 'off'
            : undefined;
        hasSavedChoices = (['kontour', 'operator'] as const).every(
          (publisher) =>
            answered(publisher, config.telemetryTier?.[publisher] ?? legacy),
        );
        if (choiceUnfinished) hasSavedChoices = false;
      } catch {
        // The running server also reports outstanding choices in its log.
      }
      if (!hasSavedChoices) {
        // A bare `station telemetry confirm` names no Station and is refused
        // (`authentication_required`) from a terminal that never paired with
        // this one, and `--api-base` alone carries no credential. So the
        // notice points at the app, and the terminal path is the pair that
        // works as printed: an IP-literal loopback endpoint (bearer
        // credentials refuse a bare `localhost`), then the saved Station. A
        // listener bound only to a non-loopback address cannot be reached on
        // loopback, so it gets the in-app path alone.
        console.error(liteTelemetryNoticeText());
        if (listensOnLoopback(host)) {
          for (const line of liteTelemetryTerminalLines(
            activeLocalApiBase(host, serverPort),
          ))
            console.error(line);
        }
      }
    }
    const activeApiBase = activeLocalApiBase(host, serverPort);
    if (activeApiBase) {
      publishActiveLocalStation(
        { apiBase: activeApiBase, ownerPid: serverProc.pid! },
        projectHome,
      );
    }
    // A SUPERVISED start does not produce here (station#3064): the service
    // supervisor publishes its own liveness onto the service-typed entry it
    // owns, keeping `env.ALLOWED_ORIGINS` intact. Registering the server
    // child under this id would be refused by the protected-type guard
    // anyway — and would print a "choose a different --instance name"
    // warning at every supervised boot, advice that is wrong for a unit
    // whose id was chosen at install.
    if (opts.supervisorPid === undefined) {
      registerStartInHomeRegistry(
        instanceId,
        projectHome,
        serverPort,
        uiPort,
        serverProc.pid!,
        consentPort,
        host,
      );
    }
    console.log(`\n  ✓ Server: http://${healthHost}:${serverPort}`);
    console.log(
      `  ✓ UI:     http://${healthHost}:${uiPort}/#station-ui-bootstrap=${uiBootstrapToken}`,
    );
    // #2612: `station open` mints a replacement and this link then stops
    // working with no other signal.
    // Same selectors this instance was started with, so the command works as
    // printed (like the "Stop with" line below).
    const openHome = renderHomeSelector(projectHome, homeSource);
    console.log(
      `            (single-use sign-in link; \`station open --print${openHome} --instance=${instanceId}\` makes a new one)`,
    );
    // Hosted runtimes do not bind a separate approvals port.
    const consentState = hostedProbeAuthority
      ? null
      : await fetchConsentAvailability(
          `${activeLocalApiBase(host, serverPort)}/api/system/instance`,
          readinessHeaders,
        );
    if (consentState?.status === 'listening') {
      console.log(`  ✓ Approvals: http://${healthHost}:${consentState.port}`);
    } else if (consentState?.status === 'unknown') {
      console.log("  Station hasn't reported whether approvals are available.");
    } else if (consentState) {
      console.log(
        `  ✗ Approvals aren't available. Station could not open port ${consentPort}. Close any program using it, then restart Station.`,
      );
    } else {
      console.log("  ✗ Approvals aren't available on this hosted Station.");
    }
    // From the server's own answer, as above: whatever has the port may accept
    // a connection too.
    const voiceProblem = hostedProbeAuthority
      ? null
      : await fetchVoiceProblem(
          `${activeLocalApiBase(host, serverPort)}/api/system/voice-port`,
          readinessHeaders,
        );
    if (voiceProblem) console.log(`  ✗ ${voiceProblem}`);
    // Unconditional: the home is the one fact a start banner can carry that
    // tells an operator whether this instance is isolated, and it was printed
    // only for `--temp-home` — so the boot that silently used the real
    // `~/.station` looked exactly like an isolated one (station#4299).
    console.log(
      `  ✓ Home:   ${projectHome} (${describeHomeSource(homeSource)})`,
    );
    if (launch.supervised) {
      console.log(
        `  ✓ Supervisor: pid ${serverProc.pid} (\`station restart\` hands off in place)`,
      );
    }
    console.log(`  ✓ Instance: ${instanceId}`);
    console.log(
      `\n  Stop with: ${renderStopCommand(instanceId, projectHome, homeSource)}`,
    );
  } catch (error) {
    const interrupted = error instanceof StartInterruptedError;
    if (interrupted) {
      console.error('Stopping Station…');
      await endStartedPrograms([serverProc.pid, uiProc.pid]);
    }
    const message = [
      error instanceof Error ? error.message : String(error),
      ...(interrupted ? [] : serverStartFailureContext(logFile)),
    ].join('\n');
    try {
      // Only what this command started, by its generation.
      stop({ generation });
    } catch (cleanupError) {
      const cleanupMessage =
        cleanupError instanceof Error
          ? cleanupError.message
          : String(cleanupError);
      throw new Error(
        `Failed to start instance ${instanceId}. ${message}\nCleanup also failed: ${cleanupMessage}`,
        { cause: new AggregateError([error, cleanupError]) },
      );
    }
    // Said only now, when what it started has ended.
    if (interrupted) throw error;
    throw new Error(`Failed to start instance ${instanceId}. ${message}`, {
      cause: error,
    });
  }
}

function loadHostedTenantRegistryForLifecycle():
  | HostedTenantRegistry
  | undefined {
  const file = process.env.STATION_HOSTED_TENANT_REGISTRY_FILE;
  if (file === undefined) return undefined;
  if (!file || file !== file.trim() || !isAbsolute(file)) {
    throw new Error(
      'STATION_HOSTED_TENANT_REGISTRY_FILE must name a regular file',
    );
  }
  let raw: string;
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('not regular');
    raw = readFileSync(file, 'utf8');
  } catch {
    throw new Error(
      'STATION_HOSTED_TENANT_REGISTRY_FILE must name a readable regular file',
    );
  }
  try {
    return parseHostedTenantRegistry(JSON.parse(raw));
  } catch (error) {
    throw new Error(
      `Invalid hosted tenant registry: ${error instanceof Error ? error.message : 'invalid JSON'}`,
    );
  }
}

export function stop(opts: StopOptions = {}): void {
  if (opts.generation !== undefined) {
    if (opts.generation)
      stopRecord(
        opts.generation,
        true,
        opts.intent ?? 'operator_stop',
        true,
        opts.onSilent,
      );
    return;
  }
  const normalizedSelector = normalizeSelector(opts);
  const matches = listRunningInstances({
    projectHome: opts.stateHome ?? normalizedSelector.baseDir,
  }).filter((record) => matchesSelector(record, normalizedSelector));
  const match = ensureSingleMatch(matches, 'stop');
  if (!match) {
    // `station stop` normally resolves the CWD-scoped lifecycle record, but a
    // desktop sidecar belongs to the HOME-scoped registry and a force-killed
    // desktop has no local record to find. For an explicit home + instance
    // target, converge only that exact stale registry entry. This never
    // signals a PID: a reused PID is merely proven not to own the record and
    // a live owner remains untouched for its real supervisor to manage.
    if (normalizedSelector.instanceId && normalizedSelector.baseDir) {
      const result = reconcileStaleInstance(
        normalizedSelector.instanceId,
        normalizedSelector.baseDir,
      );
      if (result.kind === 'removed' || result.kind === 'absent') return;
      // The service's launcher looks for what a version left running. Nothing
      // is; the record is the service's, and stays.
      if (
        result.kind === 'durable-service' &&
        process.env.STATION_SERVICE_LAUNCHER_STOP === '1'
      )
        return;
      if (result.kind === 'live-owner') {
        throw new Error(
          `Refusing to remove '${normalizedSelector.instanceId}': its registry owner is live (pid ${result.entry.pid}). No process was signalled.`,
        );
      }
      if (result.kind === 'durable-service') {
        throw new Error(
          `Refusing to remove '${normalizedSelector.instanceId}': it is a durable service record. Use station service stop --instance=${normalizedSelector.instanceId} instead.`,
        );
      }
      throw new Error(
        `Refusing to remove '${normalizedSelector.instanceId}': its registry record is not provably stale. No process was signalled.`,
      );
    }
    return;
  }
  stopRecord(match, true, opts.intent ?? 'operator_stop');
}

/** The one running instance a supervisor command targets. */
function findRunningTarget(
  opts: StopOptions,
  action: string,
): InstanceStateRecord {
  const selector = normalizeSelector(opts);
  const match = ensureSingleMatch(
    listRunningInstances({
      projectHome: opts.stateHome ?? selector.baseDir,
    }).filter((record) => matchesSelector(record, selector)),
    action,
  );
  if (!match) {
    throw new Error(
      `No running Station instance matches${selector.instanceId ? ` '${selector.instanceId}'` : ''}. Start one with \`station start\`.`,
    );
  }
  return match;
}

/** How long `station restart` waits for the instance to list its turns. */
const RUNNING_TURNS_READ_TIMEOUT_MS = 3_000;
/** Titles listed before the rest are only counted. */
const RUNNING_TURN_TITLES_SHOWN = 10;

/**
 * The agent turns running on an instance, as its
 * `GET /api/system/core-update/running-turns` lists them for this caller.
 * `hiddenCount` counts the ones in sessions the caller may not read.
 */
export interface RunningTurnsReport {
  turns: Array<{ title: string | null; engine: string }>;
  hiddenCount: number;
}

/**
 * The Station saved on this device whose endpoint is this instance (an
 * IP-literal loopback origin on its server port), with the credential it was
 * paired or self-authorized with. Loopback is not authority to the server,
 * so without one there is nothing to read the route with; no credential is
 * minted here, and none saved for any other endpoint is ever sent.
 */
function savedInstanceCredential(
  record: Pick<InstanceStateRecord, 'serverPort'>,
):
  | {
      apiBase: string;
      credential: string;
      /** Set for a CLI host enrollment, which travels only pinned (#6019). */
      transport?: ReturnType<typeof cliHostTransport>;
    }
  | undefined {
  const store = getProfileCredentialStore();
  for (const profile of readProfileStore().profiles) {
    const ref = profile.credentialRef;
    if (!ref) continue;
    if (!isLoopbackSelfAuthEndpoint(profile.endpoint)) continue;
    const endpoint = new URL(profile.endpoint);
    if (endpoint.protocol !== 'http:') continue;
    if (Number(endpoint.port) !== record.serverPort) continue;
    if (isCliHostCredentialRef(ref)) {
      let pinned: ReturnType<typeof readCliHostCredential>;
      try {
        pinned = readCliHostCredential(ref);
      } catch {
        continue;
      }
      if (pinned)
        return {
          apiBase: endpoint.origin,
          credential: pinned.credential,
          transport: cliHostTransport(pinned, endpoint.origin),
        };
      continue;
    }
    // The Station app's own host enrollment is never read here.
    if (store.status(ref) === 'unavailable') continue;
    const credential = store.get(ref);
    if (credential) return { apiBase: endpoint.origin, credential };
  }
  return undefined;
}

/**
 * What a restart of this instance is about to interrupt, read from the
 * instance itself. Best effort, and never a reason to hold the restart:
 * `undefined` when this device holds no credential for the instance, when it
 * does not answer in time or refuses, or when its answer is not the route's
 * shape (an older server).
 */
export async function readRunningTurns(
  record: Pick<InstanceStateRecord, 'serverPort'>,
  options: { timeoutMs?: number } = {},
): Promise<RunningTurnsReport | undefined> {
  try {
    const saved = savedInstanceCredential(record);
    if (!saved) return undefined;
    const response = await (saved.transport ?? fetch)(
      `${saved.apiBase}/api/system/core-update/running-turns`,
      {
        redirect: 'error',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${saved.credential}`,
        },
        signal: AbortSignal.timeout(
          options.timeoutMs ?? RUNNING_TURNS_READ_TIMEOUT_MS,
        ),
      },
    );
    if (!response.ok) return undefined;
    const body = (await response.json()) as {
      turns?: unknown;
      hiddenCount?: unknown;
    } | null;
    if (!body || !Array.isArray(body.turns)) return undefined;
    return {
      turns: body.turns.flatMap(
        (turn: { title?: unknown; engine?: unknown }) =>
          turn && typeof turn.engine === 'string' && turn.engine
            ? [
                {
                  title:
                    typeof turn.title === 'string' && turn.title
                      ? turn.title
                      : null,
                  engine: turn.engine,
                },
              ]
            : [],
      ),
      hiddenCount:
        typeof body.hiddenCount === 'number' &&
        Number.isSafeInteger(body.hiddenCount) &&
        body.hiddenCount > 0
          ? body.hiddenCount
          : 0,
    };
  } catch {
    return undefined;
  }
}

/**
 * The lines that tell the operator what is about to be interrupted: how many
 * turns, the titles this device may read, and a count of the rest. Empty when
 * nothing is running or nothing could be read. A title is another session's
 * text, so it is escaped for the terminal.
 */
export function describeRunningTurns(
  report: RunningTurnsReport | undefined,
): string[] {
  if (!report) return [];
  const total = report.turns.length + report.hiddenCount;
  if (total === 0) return [];
  const lines = [
    `${total} agent ${total === 1 ? 'turn is' : 'turns are'} running and will be interrupted:`,
  ];
  for (const turn of report.turns.slice(0, RUNNING_TURN_TITLES_SHOWN)) {
    lines.push(
      `  · ${terminalSafeText(turn.title ?? UNTITLED_CHAT_TITLE)} (${terminalSafeText(turn.engine)})`,
    );
  }
  const unlisted = report.turns.length - RUNNING_TURN_TITLES_SHOWN;
  if (unlisted > 0) lines.push(`  · ${unlisted} more`);
  if (report.hiddenCount > 0) {
    const sessions =
      report.hiddenCount === 1
        ? 'a session this device may not read'
        : 'sessions this device may not read';
    lines.push(
      report.turns.length > 0
        ? `  · ${report.hiddenCount} more in ${sessions}`
        : `  · ${report.hiddenCount} in ${sessions}`,
    );
  }
  return lines;
}

function describeDirectStart(record: InstanceStateRecord): string {
  return `Station instance ${record.instanceId} runs without the process supervisor (an earlier CLI started it, or ${DIRECT_LAUNCH_ENV}=1 was set)`;
}

/**
 * `station restart`: hands the instance to a new core server generation
 * through its supervisor. Connections wait in the supervisor's listeners
 * while the generations swap; a generation that fails to come up is rolled
 * back to the entry that was serving. Agent turns do not survive the swap:
 * the ones running are printed first, when this device can read them.
 * Resolves once the new generation serves; throws when the handoff rolled
 * back or was refused.
 */
export async function restart(opts: StopOptions = {}): Promise<void> {
  // Refuse before asking the supervisor to drain the healthy generation.
  loadInstalledManagedPolicyChecked();
  const record = findRunningTarget(opts, 'restart');
  if (!record.supervised) {
    throw new Error(
      `${describeDirectStart(record)}, so it cannot restart in place. Restart it with \`station start --force\`, passing the options it was started with.`,
    );
  }
  // The handoff stops the serving generation's engines: say what that
  // interrupts before it happens. Nothing is asked, and nothing waits on it.
  for (const line of describeRunningTurns(await readRunningTurns(record)))
    console.log(line);
  console.log(`Handing ${record.instanceId} to a new core generation…`);
  const result = await runSupervisorHandoff(
    supervisorTarget(record),
    (message) => {
      if (message.type === 'handoff.progress') {
        console.log(`  · ${message.phase} (generation ${message.generation})`);
      }
    },
  );
  const final = result.messages.find(
    (message) => message.type === 'handoff.result',
  );
  if (final?.type !== 'handoff.result') {
    throw new Error(
      `Could not restart ${record.instanceId} through its supervisor: ${result.detail || 'it gave no result'}.`,
    );
  }
  if (final.outcome === 'committed') {
    // The new generation ran the instance's build directory as it is now:
    // record that build, so status and the start banner's identity follow it.
    const served = readBuildManifest(record.instanceId);
    if (served && served.sha !== record.build?.sha) {
      writeInstanceState({ ...record, build: served });
    }
    console.log(
      `  ✓ Restarted: generation ${final.generation} serves${final.bootId ? ` (boot ${final.bootId})` : ''}`,
    );
    return;
  }
  if (final.outcome === 'rolled-back') {
    throw new Error(
      `Restart of ${record.instanceId} rolled back (${final.reason ?? 'no reason given'}); ${final.generation ? `generation ${final.generation} serves the previous entry` : 'the supervisor is restarting the previous entry'}.`,
    );
  }
  throw new Error(
    `The supervisor of ${record.instanceId} refused the restart (${final.reason ?? 'no reason given'}).`,
  );
}

/** What `station doctor` reports about one running instance's shell host (#3994). */
export interface TerminalShellHostReport {
  instanceId: string;
  /** The PTY workload host bundle beside the server bundle the supervisor runs. */
  hostBundle: boolean;
  supervised: boolean;
  /**
   * `granted`: shells are supervisor workloads and survive core restarts.
   * `not-granted`: the supervisor answered without granting `workloads`.
   * `unknown`: it did not answer, or predates reporting grants.
   */
  workloads: 'granted' | 'not-granted' | 'unknown';
  /** The supervisor's workload host is configured and running. */
  hostAvailable: boolean | null;
  detail: string;
}

/**
 * The shell host of each running instance: whether its supervisor granted
 * the core `workloads`, and whether the PTY host bundle is present. Read-only:
 * it reclaims no stale record and only asks a supervisor for its status.
 */
export function inspectTerminalShellHosts(
  projectHome: string | undefined,
): TerminalShellHostReport[] {
  return listRunningInstances({ reclaimStale: false, projectHome }).map(
    (record) => {
      const serverDir = resolveBuildPaths(record.instanceId).server;
      const hostBundle = [CWD, record.cwd].some((root) =>
        existsSync(join(root, serverDir, WORKLOAD_HOST_BUNDLE_NAME)),
      );
      const base = {
        instanceId: record.instanceId,
        hostBundle,
        supervised: record.supervised === true,
      };
      if (!record.supervised)
        return {
          ...base,
          workloads: 'not-granted' as const,
          hostAvailable: null,
          detail: 'started without the supervisor',
        };
      const result = requestSupervisorSync(
        supervisorTarget(record),
        'status',
        5_000,
      );
      const reply = result.messages.find(
        (message) => message.type === 'status.result',
      );
      if (reply?.type !== 'status.result')
        return {
          ...base,
          workloads: 'unknown' as const,
          hostAvailable: null,
          detail: `supervisor did not report its status: ${result.detail || 'no answer'}`,
        };
      const { active, workloadHost } = reply.status;
      if (!active || active.capabilities === undefined)
        return {
          ...base,
          workloads: 'unknown' as const,
          hostAvailable: workloadHost?.available ?? null,
          detail: active
            ? 'supervisor predates reporting granted capabilities'
            : 'no active core generation',
        };
      const granted = active.capabilities.includes('workloads');
      return {
        ...base,
        workloads: granted ? ('granted' as const) : ('not-granted' as const),
        hostAvailable: workloadHost?.available ?? null,
        detail: granted
          ? 'shells are supervisor workloads'
          : workloadHost?.available === false
            ? 'the supervisor has no workload host'
            : 'the core did not ask for workloads',
      };
    },
  );
}

/** `station supervisor status`: what the instance's supervisor reports. */
export function supervisorStatus(
  opts: StopOptions & { json?: boolean } = {},
): void {
  const record = findRunningTarget(opts, 'supervisor status');
  if (!record.supervised) {
    if (opts.json) {
      console.log(
        JSON.stringify({ instanceId: record.instanceId, supervised: false }),
      );
    } else {
      console.log(`${describeDirectStart(record)}.`);
    }
    return;
  }
  const result = requestSupervisorSync(
    supervisorTarget(record),
    'status',
    15_000,
  );
  const reply = result.messages.find(
    (message) => message.type === 'status.result',
  );
  if (reply?.type !== 'status.result') {
    throw new Error(
      `Could not read the supervisor status of ${record.instanceId}: ${result.detail || 'no answer'}.`,
    );
  }
  const status = reply.status;
  if (opts.json) {
    console.log(JSON.stringify(status, null, 2));
    return;
  }
  const { supervisor, active, trial, listeners, restarts } = status;
  console.log(
    [
      `Supervisor of ${supervisor.instance}: ${status.state}`,
      `  pid ${supervisor.pid}, version ${supervisor.version}, protocol ${supervisor.protocol.major}.${supervisor.protocol.minor}`,
      active
        ? `  Active: generation ${active.generation} (pid ${active.pid ?? 'unknown'}, ${active.state}${active.bootId ? `, boot ${active.bootId}` : ''})`
        : '  Active: none',
      ...(active ? [`          ${active.entry}`] : []),
      ...(trial
        ? [
            `  Trial:  generation ${trial.generation} (pid ${trial.pid ?? 'unknown'}, ${trial.state})`,
          ]
        : []),
      `  Listeners: ${listeners.length > 0 ? listeners.map((listener) => `${listener.name} ${listener.port}`).join(', ') : 'none held'}`,
      `  Restarts: ${restarts.consecutiveFailures} consecutive failure(s)${restarts.lastBackoffMs !== null ? `, last backoff ${restarts.lastBackoffMs}ms` : ''}`,
    ].join('\n'),
  );
}

export function link(): void {
  createPathLink(CWD);
}

export function shortcut(): void {
  createAppShortcut(CWD);
}

export async function clean(
  forceOrOptions: boolean | CleanOptions = false,
): Promise<void> {
  const options =
    typeof forceOrOptions === 'boolean'
      ? { force: forceOrOptions }
      : forceOrOptions;
  const {
    projectHome,
    homeSource,
    isDefaultHome,
    instanceId,
    serverPort,
    uiPort,
  } = resolveCleanTarget(options);

  if (isDefaultHome && !options.allowDefaultHomeClean) {
    throw new Error(
      'Refusing to clean the default Station home. Use --temp-home for hermetic runs, or pass --allow-default-home-clean when you truly intend to delete ~/.station.',
    );
  }

  announceHome(projectHome, homeSource);
  // Before the question below: nobody can say yes for somebody else.
  const stillAdmitted = admitRemoval(projectHome);

  if (!options.force) {
    console.log(`\n⚠️  This will delete ${projectHome} which includes:`);
    console.log('   - All installed plugins');
    console.log('   - Conversation history');
    console.log('   - Tool configurations');
    if (listKeptHomeData(projectHome).length > 0)
      console.log('   - The copies of your data kept after a failed update');
    console.log('');

    const confirmed = await promptYN('Continue?');
    console.log('');
    if (!confirmed) {
      console.log('Cancelled.');
      process.exit(0);
    }
  }

  stop({ instanceId, serverPort, uiPort, baseDir: projectHome });
  const maintenance = acquireStationHomeMaintenanceLease(projectHome);
  let keptCopies: KeptHomeData[] = [];
  try {
    assertStationHomeInactive(projectHome, 'clean');
    assertUpdateSettledBefore(projectHome, 'clean');
    keptCopies = listKeptHomeData(projectHome);
    stillAdmitted();
    rmSync(projectHome, { recursive: true, force: true });
    removeOwnedBuildOutputs(resolveBuildPaths(instanceId));
  } finally {
    maintenance.release();
  }
  console.log('  ✓ Cleaned');
  if (keptCopies.length > 0)
    console.log(
      `  Also deleted the copies of your data kept after a failed update (${describeBytes(keptCopies.reduce((total, kept) => total + kept.bytes, 0))})`,
    );
}

/**
 * station#1913: archives (never deletes) an existing Station home so it can
 * be recreated fresh, then reports the archive path. This is the supported
 * command the `STATION_HOME_RESET_REQUIRED` error names -- previously an
 * operator had to improvise `mv $STATION_HOME $STATION_HOME.bak` over SSH,
 * racing whatever restarts the process (a systemd rollback recreated the
 * marker-less home before the next attempt landed).
 *
 * Unlike `clean`, this never removes the shared build output and never stops
 * a running instance on the caller's behalf -- it refuses outright, because
 * archiving the home out from under a live instance would corrupt whatever
 * that instance is doing mid-write.
 */
export function homeReset(options: HomeResetOptions = {}): HomeResetResult {
  const projectHome = resolveHomeCommandTarget(options);
  const stillAdmitted = admitRemoval(projectHome);

  if (options.ifIncompatible && !stationHomeSchemaNeedsReset(projectHome)) {
    return { archived: false, projectHome };
  }

  if (!options.confirm) {
    throw new Error(
      `Refusing to reset Station home '${projectHome}' without confirmation. Data is archived, never deleted, but re-run with --confirm to proceed.`,
    );
  }

  assertStationHomeInactive(projectHome, 'reset');
  const maintenance = acquireStationHomeMaintenanceLease(projectHome);
  try {
    assertStationHomeInactive(projectHome, 'reset');
    if (options.ifIncompatible && !stationHomeSchemaNeedsReset(projectHome)) {
      return { archived: false, projectHome };
    }
    if (!existsSync(projectHome)) {
      return { archived: false, projectHome };
    }
    assertUpdateSettledBefore(projectHome, 'reset');

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    let archivePath = `${projectHome}.pre-schema-reset.${stamp}`;
    for (let suffix = 1; existsSync(archivePath); suffix += 1) {
      archivePath = `${projectHome}.pre-schema-reset.${stamp}-${suffix}`;
    }
    stillAdmitted();
    renameSync(projectHome, archivePath);
    return { archived: true, archivePath, projectHome };
  } finally {
    maintenance.release();
  }
}

/**
 * The service's launcher would put the earlier data into whatever is at this
 * path next, so an unfinished update is settled before the home goes. A
 * restored backup would also take the manifest along that holds the home.
 */
function assertUpdateSettledBefore(
  projectHome: string,
  operation: 'clean' | 'reset' | 'restore',
): void {
  const hold = readStationHomeUpdateHold(projectHome);
  if (hold)
    throw new Error(
      `Cannot ${operation} Station home '${projectHome}': ${describeStationHomeUpdateState(hold)}. ${describeStationHomeUpdateRecovery(hold)}. Nothing was changed.`,
    );
}

function assertStationHomeInactive(
  projectHome: string,
  operation: 'backup' | 'clean' | 'reset' | 'restore',
): void {
  const normalizedSelector = normalizeSelector({ baseDir: projectHome });
  const runningMatches = listRunningInstances({ projectHome }).filter(
    (record) => matchesSelector(record, normalizedSelector),
  );
  // Read the registry KEYS too, not just findRunning's values: the id is the
  // only handle a reader has for stopping the thing, and findRunning discards
  // it (station#3064 made this population include supervised services, whose
  // remedy is a different command).
  const registryPath = resolveInstanceRegistryPath(projectHome);
  let registryPathExists = true;
  try {
    if (!lstatSync(registryPath).isFile()) {
      throw new Error(
        `Station instance registry is not a regular file: ${registryPath}`,
      );
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    registryPathExists = false;
  }
  const homeInstances = registryPathExists
    ? findRunningHomeInstances(projectHome)
    : [];
  const idByPort = new Map<number, string>();
  if (registryPathExists) {
    for (const [id, entry] of Object.entries(
      readInstanceRegistry(projectHome).instances,
    )) {
      idByPort.set(entry.port, id);
    }
  }
  if (runningMatches.length === 0 && homeInstances.length === 0) return;
  throw new Error(
    [
      `Refusing to ${operation} '${projectHome}' while a Station instance is running:`,
      ...runningMatches.map((record) => `  - ${describeInstance(record)}`),
      ...homeInstances.map((instance) => {
        const id = idByPort.get(instance.port);
        const target = id ? ` --instance=${id}` : '';
        // A supervised service is not stoppable with `station stop` — that
        // path signals a CLI-started process. Name the command that works.
        const remedy =
          instance.type === 'service'
            ? `station service stop${target}`
            : `station stop${target}`;
        return `  - ${id ? `${id} (${instance.type})` : instance.type} pid=${String(instance.pid)} port=${String(instance.port)} — stop with '${remedy}'`;
      }),
      'Stop the instances above, then re-run.',
    ].join('\n'),
  );
}

export interface HomeVerifyResult extends StoreIntegrityReport {
  homeDir: string;
  /** Process exit code the verdicts imply — see `STORE_INTEGRITY_EXIT_CODE`. */
  exitCode: number;
}

/**
 * Verifies the SQLite stores a Station home owns, without stopping it.
 *
 * Deliberately does NOT call `assertStationHomeInactive`: the check opens a
 * read-only connection, which blocks no writer in WAL, and an operator asking
 * "is my history intact?" while Station is running is the case this exists
 * for. Every other `home` action mutates the home and refuses for that reason.
 *
 * Reports each store separately, and reports "could not look" as its own
 * verdict rather than as damage — a missing scheduler ledger on a home that
 * has never scheduled anything is not a corrupt database.
 */
export function homeVerify(options: HomeCommandOptions = {}): HomeVerifyResult {
  const projectHome = resolveHomeCommandTarget(options);
  // A mistyped `--base` must not read as good news. Without this, verifying a
  // home that does not exist reports every store `absent` — which is true of
  // an empty directory and true of a path with a typo in it, and an operator
  // asking "is my data OK?" would take it for yes (station#3218 review).
  if (!existsSync(projectHome)) {
    // `code` is what lets the CLI map this to exit 3 ("nothing was
    // verified") instead of the generic catch's exit 1 — which the exit
    // table reserves for "the bytes are bad". A monitoring script keying
    // corruption alerts on exit 1 must not page for a typo'd path.
    throw Object.assign(
      new Error(
        `No Station home at ${projectHome}. Check the path, or start Station to create one.`,
      ),
      { code: 'STATION_HOME_MISSING' },
    );
  }
  const results: StoreIntegrityResult[] = stationHomeStorePaths(
    projectHome,
  ).map((databasePath) => verifySqliteStore(databasePath));
  return {
    homeDir: projectHome,
    checkedAt: new Date().toISOString(),
    results,
    exitCode: storeIntegrityExitCode(results),
  };
}

/** Explicit target only: no default-home resolution, announcement or bootstrap. */
export function homeRecoveryPlan(projectHome: string) {
  return inspectStationHomeRecovery({ homeDir: projectHome });
}

export function homeBackup(
  options: HomeBackupOptions = {},
): StationHomeBackupResult & { projectsOutside: ProjectOutsideHome[] } {
  const projectHome = resolveHomeCommandTarget(options);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outputDir = resolve(
    options.outputDir ?? `${projectHome}.backup.${stamp}`,
  );
  askWhoseDataFolder(projectHome);
  assertStationHomeInactive(projectHome, 'backup');
  if (!(options.keepsRights ?? driveKeepsRights)(outputDir))
    console.error(
      "This drive can't keep others out. Whoever has it can read this backup, with your keys.",
    );
  const backup = createStationHomeBackup({
    homeDir: projectHome,
    outputDir,
    assertInactive: () => assertStationHomeInactive(projectHome, 'backup'),
  });
  return { ...backup, projectsOutside: projectsOutsideHome(projectHome) };
}

export function homeRestore(
  options: HomeRestoreOptions,
): StationHomeRestoreResult {
  const projectHome = resolveHomeCommandTarget(options);
  askWhoseDataFolder(projectHome);
  assertStationHomeInactive(projectHome, 'restore');
  assertUpdateSettledBefore(projectHome, 'restore');
  return restoreStationHomeBackup({
    backupDir: resolve(options.backupDir),
    homeDir: projectHome,
    confirm: options.confirm === true,
    assertInactive: () => assertStationHomeInactive(projectHome, 'restore'),
  });
}

interface PackagedInstallState {
  schemaVersion: 3 | 4;
  channel: PackagedRuntimeChannel;
  releaseChannel: PackagedReleaseChannel;
  installRoot: string;
  stationHome: string;
  stationRoot: string;
  /**
   * Schema 4: the signed public manifest this install came from, or null for
   * the authenticated GitHub-release path. Schema 3 predates it.
   */
  manifestUrl?: string | null;
}

/**
 * Permission bits mean nothing on Windows (Node.js reports every writable
 * file as 0o666): there an install root's protection is its DACL, which
 * delegatePackagedUpgradeIfPresent verifies once for the whole root.
 */
const POSIX_PACKAGED_MODES = process.platform !== 'win32';

function readSafePackagedFile(
  path: string,
  description: string,
  requirePrivate = false,
): string {
  const info = lstatSync(path);
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    (typeof process.getuid === 'function' && info.uid !== process.getuid()) ||
    (POSIX_PACKAGED_MODES &&
      (info.mode & (requirePrivate ? 0o077 : 0o022)) !== 0)
  ) {
    throw new Error(
      `${description} must be a same-user regular file with safe permissions`,
    );
  }
  return readFileSync(path, 'utf8');
}

function readSafePackagedInstallState(path: string): PackagedInstallState {
  const value = JSON.parse(
    readSafePackagedFile(path, 'packaged install state', true),
  ) as Partial<PackagedInstallState> & { prerelease?: unknown };
  if (
    typeof value.installRoot !== 'string' ||
    typeof value.stationHome !== 'string' ||
    typeof value.stationRoot !== 'string'
  ) {
    throw new Error('packaged install state is malformed');
  }
  if (
    (value.schemaVersion !== 3 && value.schemaVersion !== 4) ||
    (value.schemaVersion === 4 &&
      value.manifestUrl !== null &&
      typeof value.manifestUrl !== 'string') ||
    !isPackagedReleaseChannel(value.releaseChannel) ||
    value.channel !== STATION_RELEASE_RINGS[value.releaseChannel].runtimeChannel
  ) {
    throw new Error('packaged install state is malformed');
  }
  return value as PackagedInstallState;
}

function assertSafePackagedDirectory(path: string, description: string): void {
  const info = lstatSync(path);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    (typeof process.getuid === 'function' && info.uid !== process.getuid()) ||
    (POSIX_PACKAGED_MODES && (info.mode & 0o022) !== 0)
  ) {
    throw new Error(
      `${description} must be a same-user directory that is not group/world writable`,
    );
  }
}

/**
 * A release without `.git` is never a source checkout. It must prove the
 * installer-owned state before it may touch the network; falling through to
 * Git would turn old or copied release files into an unsigned update path.
 *
 * Both installer layouts put the active release two levels below the install
 * root: `<root>/releases/<sha>` (a source release) and
 * `<root>/versions/<version>` (a prebuilt archive, #2675 B2). Either one
 * carries the install.sh that installed it, and the upgrade re-runs it.
 */
function delegatePackagedUpgradeIfPresent(
  beforeInstall: (stationHome: string, installRoot: string) => void,
  managedUpdates: ManagedPolicyUpdatesLimit | null = null,
): string | null {
  if (existsSync(join(CWD, '.git'))) return null;
  const releasesRoot = resolve(CWD, '..');
  const installRoot = resolve(releasesRoot, '..');
  assertSafePackagedDirectory(installRoot, 'packaged install root');
  // install.ps1 restricts the install root to the current user (#2675 W2);
  // a no-op off Windows.
  assertWindowsPathsTrusted(runWindowsTrustCommand, [
    { kind: 'directory', path: installRoot },
  ]);
  assertSafePackagedDirectory(releasesRoot, 'packaged releases root');
  assertSafePackagedDirectory(CWD, 'packaged active release');
  const manifestPath = join(CWD, PACKAGED_RELEASE_MANIFEST_FILENAME);
  if (!existsSync(manifestPath)) {
    throw new Error(
      'Cannot upgrade a non-Git checkout without signed packaged release provenance.',
    );
  }
  const manifest = validatePackagedReleaseManifest(
    JSON.parse(
      readSafePackagedFile(manifestPath, 'packaged release provenance'),
    ),
  );
  if (!manifest) throw new Error('packaged release provenance is invalid');

  const state = readSafePackagedInstallState(
    join(installRoot, '.station-release-state.json'),
  );
  // The manifest's `channel` is the runtime channel (stable|nightly); the
  // persisted ring is a release channel, so compare releaseChannel to
  // releaseChannel.
  if (manifest.releaseChannel !== state.releaseChannel) {
    throw new Error(
      'packaged release provenance does not match the persisted release ring',
    );
  }
  if (realpathSync(state.installRoot) !== realpathSync(installRoot)) {
    throw new Error('packaged install state does not contain this release');
  }
  const marker = join(installRoot, INSTALL_ROOT_MARKER_FILENAME);
  if (
    readSafePackagedFile(marker, 'packaged install ownership marker') !==
    INSTALL_ROOT_MARKER_CONTENT
  ) {
    throw new Error('packaged install ownership marker is invalid');
  }
  const current = join(installRoot, 'current');
  if (
    !lstatSync(current).isSymbolicLink() ||
    realpathSync(current) !== realpathSync(CWD)
  ) {
    throw new Error('packaged current link does not resolve to this release');
  }
  // #4522: the managed policy decides where this ring may update from (or
  // that it may not), before the service check and the installer run.
  const managedEnv = managedInstallerEnv({
    updates: managedUpdates,
    ring: state.releaseChannel,
    platform: process.platform,
    requestedManifestUrl: process.env.STATION_INSTALL_PUBLIC_MANIFEST_URL,
  });
  // install.sh on Linux and macOS, install.ps1 on Windows (#2675 W2).
  const installer = packagedInstallerCommand(CWD);
  readSafePackagedFile(installer.file, 'packaged release installer');
  beforeInstall(state.stationHome, installRoot);

  // The recorded manifest makes the upgrade follow the same signed path the
  // install came from with no environment (#2675); an explicit
  // STATION_INSTALL_PUBLIC_MANIFEST_URL still wins.
  const manifestUrl =
    process.env.STATION_INSTALL_PUBLIC_MANIFEST_URL ||
    (typeof state.manifestUrl === 'string' ? state.manifestUrl : undefined);
  execFileSync(installer.command, installer.args, {
    cwd: CWD,
    env: {
      // Not the bootstrap's channel-default ports: install.sh would take them
      // as explicit and refuse a service running on the recorded ones.
      ...installerInheritedEnv(process.env),
      STATION_CHANNEL: state.channel,
      STATION_ROOT: state.stationRoot,
      STATION_HOME: state.stationHome,
      STATION_INSTALL_ROOT: state.installRoot,
      ...(manifestUrl
        ? { STATION_INSTALL_PUBLIC_MANIFEST_URL: manifestUrl }
        : {}),
      // Last, so a mirror replaces the recorded manifest.
      ...managedEnv,
    },
    stdio: 'inherit',
    windowsHide: true,
  });
  return state.stationHome;
}

/** Synchronous command runner for the read-only service probes below. */
function runServiceProbe(
  command: string,
  args: string[],
): ReturnType<CommandRunner> {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    windowsHide: true,
  });
  return {
    error: result.error,
    status: result.status,
    stderr: typeof result.stderr === 'string' ? result.stderr : undefined,
    stdout: typeof result.stdout === 'string' ? result.stdout : undefined,
  };
}

/**
 * #2674: under an installed service, the live instance `upgrade` would stop is
 * the service's supervised child. The supervisor exits with it, launchd/systemd
 * restart the unit within seconds, and its `buildIfStale` races this upgrade's
 * own pull and build in the same checkout (for a packaged install, the
 * installer's swap). Refuse before touching anything and name the sequence
 * that is safe; orchestrating stop/upgrade/start is deliberately not done here.
 */
function assertNoSupervisingService(
  stationHome: string,
  options: {
    archiveInstallRoot?: string;
    ignoreUnknownServiceState?: boolean;
    repoPath?: string;
  },
) {
  const supervising = findSupervisingServices(stationHome, {
    fs: { existsSync, readFileSync, readdirSync, realpathSync },
    platform: process.platform,
    run: runServiceProbe,
    ...(options.repoPath === undefined ? {} : { repoPath: options.repoPath }),
    ...(options.archiveInstallRoot === undefined
      ? {}
      : { archiveInstallRoot: options.archiveInstallRoot }),
  });
  if (supervising.length === 0) return;
  // The override is for a probe that cannot answer (a broken backend, a
  // stale manifest whose unit is gone) — never for a unit reported running.
  if (
    options.ignoreUnknownServiceState &&
    supervising.every((service) => service.state === 'unknown')
  ) {
    console.warn(
      [
        `WARNING: ${IGNORE_SERVICE_STATE_FLAG}: proceeding although Station could not determine whether these installed services are running:`,
        ...supervising.map(
          (service) =>
            `  - ${service.instanceId} (${service.detail ?? 'state unknown'}; manifest ${service.manifestPath})`,
        ),
        'If one of them is in fact supervising this Station, it will restart the server mid-upgrade.',
      ].join('\n'),
    );
    return;
  }
  throw new Error(renderSupervisingServiceRefusal(supervising));
}

function reportSchedulingPolicyUpgradeGuidance(stationHome?: string): void {
  const serviceDirectory = join(
    stationHome ?? resolveLifecycleHomeTarget().projectHome,
    'service',
  );
  let entries: Array<{ isFile(): boolean; name: string }>;
  try {
    entries = readdirSync(serviceDirectory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    try {
      const manifest = JSON.parse(
        readFileSync(join(serviceDirectory, entry.name), 'utf8'),
      ) as {
        instanceId?: unknown;
        allowedOrigins?: unknown;
        baseDir?: unknown;
        features?: unknown;
        host?: unknown;
        installRoot?: unknown;
        kind?: unknown;
        platform?: unknown;
        serverPort?: unknown;
        stationRoot?: unknown;
        taskName?: unknown;
        uiPort?: unknown;
        unitPath?: unknown;
      };
      if (
        (manifest.platform !== 'darwin' &&
          manifest.platform !== 'linux' &&
          manifest.platform !== 'win32') ||
        manifest.platform !== process.platform ||
        typeof manifest.instanceId !== 'string' ||
        typeof manifest.unitPath !== 'string' ||
        (manifest.platform === 'win32' && typeof manifest.taskName !== 'string')
      ) {
        continue;
      }
      const scheduling = inspectServiceSchedulingPolicy(
        {
          platform: manifest.platform,
          ...(typeof manifest.taskName === 'string'
            ? { taskName: manifest.taskName }
            : {}),
          unitPath: manifest.unitPath,
        },
        { run: runServiceProbe },
      );
      if (scheduling.status === 'stale') {
        console.log(
          `\nService scheduling is stale for ${manifest.instanceId} (${scheduling.observed}, expected ${scheduling.expected}).`,
        );
        // From the installed unit itself: it is named by instance id
        // alone, so this home's manifest may not describe it (#4189).
        const remedy = resolveInstalledServiceRemedy(
          {
            ...manifest,
            platform: manifest.platform,
            taskName:
              typeof manifest.taskName === 'string'
                ? manifest.taskName
                : undefined,
            unitPath: manifest.unitPath,
          },
          stationHome,
          { fs: { readFileSync }, run: runServiceProbe },
        );
        console.log(
          remedy.command
            ? `Run "${remedy.command}" to update the registration; upgrade does not reinstall services automatically.`
            : `Station will not suggest a reinstall command: ${remedy.reason} Upgrade does not reinstall services automatically.`,
        );
      } else if (scheduling.status === 'unknown') {
        console.log(
          `\nService scheduling could not be verified for ${manifest.instanceId} (${scheduling.reason ?? 'policy could not be read'}).`,
        );
        const statusCommand = renderServiceStatusCommand(manifest, stationHome);
        console.log(
          statusCommand
            ? `Run "${statusCommand}" for details; upgrade does not reinstall services automatically.`
            : 'The installed registration does not record its Station home, so Station will not suggest a status command. Inspect its manifest for details; upgrade does not reinstall services automatically.',
        );
      } else if (scheduling.status === 'operator-override') {
        console.log(
          `\nService scheduling has an operator override for ${manifest.instanceId} (${scheduling.observed}). No Station action is required.`,
        );
      }
    } catch {
      // Upgrade guidance is advisory. An unreadable or malformed manifest is
      // intentionally not guessed to be either current or stale.
    }
  }
}

/**
 * The repository's owned dependency bootstrap, as a `npm run` script — the
 * script interface this file already uses for `build:server`/`build:ui`.
 *
 * `dependencies:install` runs `scripts/dependency-lifecycle.mjs install`,
 * which bootstraps the exact pinned pnpm, validates the lifecycle allowlist
 * against the lockfile, stages the reviewed prebuilds, runs only the approved
 * install hooks plus Station's own, and verifies the result. A raw
 * `npm install` (station#1747) does none of that, and npm is not this
 * workspace's package manager at all, so it leaves a `node_modules` the
 * rebuild below cannot rely on.
 *
 * `install` rather than `ci`: `ci` is the same code path with
 * `--frozen-lockfile`, which refuses whenever `package.json` and
 * `pnpm-lock.yaml` disagree. That is a normal state in the developer
 * checkouts this path serves — a packaged install never reaches here, it
 * delegates to `install.sh` above — and `npm install` never refused for it,
 * so `ci` would turn a working upgrade into a hard failure over a local
 * dependency edit. The `station` launcher's cold bootstrap uses `ci` because
 * it installs a freshly cloned checkout nobody has edited yet.
 */
const UPGRADE_DEPENDENCY_INSTALL_COMMAND = `npm run ${OWNED_DEPENDENCY_INSTALL_SCRIPT}`;

export interface UpgradeOptions extends BuildOptions {
  /**
   * Proceed past installed services whose running state could not be
   * determined (`--ignore-service-state`). Never overrides a running one.
   */
  ignoreUnknownServiceState?: boolean;
  /** Asks about the data folder that is worked in, before anything changes. */
  askAbout?: (home: string) => void;
  /** Named by an option: an installed Station can't be moved by an upgrade. */
  namedHome?: string;
}

function assertSameHome(named: string, recorded: string): void {
  const real = (path: string) => {
    let found = resolve(path);
    try {
      found = realpathSync.native(path);
    } catch {
      // Not there: judged by its name.
    }
    return process.platform === 'win32' ? found.toLowerCase() : found;
  };
  if (real(named) !== real(recorded))
    throw new Error(
      `This Station's data folder is ${recorded}, not ${named}. Nothing was changed. Run station upgrade without --home or --base.`,
    );
}

/**
 * #2675: a prebuilt archive has no `git pull` and no toolchain to rebuild
 * with. One that install.sh installed (`<install root>/versions/<version>`
 * with the installer's state beside it) upgrades by re-running its installer,
 * like a source release. Any other extracted archive has no installer-owned
 * layout to update, so name the manual route.
 */
export function isInstallerOwnedArchiveVersion(root: string): boolean {
  const versions = resolve(root, '..');
  return (
    basename(versions) === 'versions' &&
    existsSync(join(versions, '..', '.station-release-state.json'))
  );
}

export function renderPrebuiltArchiveUpgradeRefusal(
  codeRoot: Extract<LifecycleCodeRoot, { kind: 'prebuilt-archive' }>,
  stateDir: string,
): string {
  const { release } = codeRoot;
  return [
    `station upgrade cannot update a prebuilt Station archive in place: ${codeRoot.root} is v${packagedReleaseVersion(release)} (${release.sha.slice(0, 12)}, ${release.releaseChannel} ring), and install.sh did not install it. Nothing was changed.`,
    'Install through install.sh to get upgrades (`station upgrade` re-runs the installer that installed the version).',
    'To move this copy to a newer version by hand: download the newer station-server-<os>-<arch> archive for this ring, run `station stop` here, extract the new archive into its own directory, and run `station start` from there.',
    `Instance state for the ${release.channel} channel lives in ${stateDir}, outside every version directory, so the new version sees and stops what this one started.`,
  ].join('\n');
}

export async function upgrade(options: UpgradeOptions = {}): Promise<void> {
  // #4522: first, before any refusal that would suggest another way to
  // update. An installed policy Station cannot read refuses the upgrade the
  // way it refuses server startup.
  const managedUpdates = installedManagedUpdates();
  // `off` refuses every install kind; a disallowed nightly is checked
  // against the packaged ring below, the only install with one.
  const managedOff = managedUpdatesRefusal(managedUpdates, null);
  if (managedOff)
    throw new Error(`station upgrade: ${managedOff}. Nothing was changed.`);
  if (
    LIFECYCLE_CODE_ROOT.kind === 'prebuilt-archive' &&
    !isInstallerOwnedArchiveVersion(LIFECYCLE_CODE_ROOT.root)
  ) {
    throw new Error(
      renderPrebuiltArchiveUpgradeRefusal(
        LIFECYCLE_CODE_ROOT,
        resolveLifecycleState(options.baseDir).stateDir,
      ),
    );
  }
  const { ignoreUnknownServiceState, askAbout, namedHome, ...buildOptions } =
    options;
  // A packaged install proves its provenance first; the service check runs on
  // the home that provenance names, before the installer swaps anything.
  // Under a prebuilt archive, a service that runs this install root's
  // `current` does not block: install.sh stops it, switches `current`, and
  // starts it again, rolling back if the new version does not come up with
  // its identity (#2675 slice C). A source release has no such service.
  const packagedStationHome = delegatePackagedUpgradeIfPresent(
    (home, installRoot) => {
      if (namedHome) assertSameHome(namedHome, home);
      askAbout?.(home);
      assertNoSupervisingService(home, {
        ignoreUnknownServiceState,
        ...(LIFECYCLE_CODE_ROOT.kind === 'prebuilt-archive'
          ? { archiveInstallRoot: installRoot }
          : {}),
      });
    },
    managedUpdates,
  );
  if (packagedStationHome !== null) {
    reportSchedulingPolicyUpgradeGuidance(packagedStationHome);
    return;
  }
  // #4522: a source checkout pulls from its git remote, which the mirror
  // does not serve.
  if (managedUpdates?.feedUrl !== undefined)
    throw new Error(
      "station upgrade: This machine's managed policy takes updates only from the organization's mirror, which a source checkout cannot update from. Nothing was changed.",
    );
  // Source checkout: only services installed from THIS checkout are raced by
  // its rebuild (`service install` records the checkout as `repoPath`).
  const sourceHome = resolveLifecycleHomeTarget({
    baseDir: options.baseDir,
  }).projectHome;
  askAbout?.(sourceHome);
  assertNoSupervisingService(sourceHome, {
    ignoreUnknownServiceState,
    repoPath: CWD,
  });
  const liveInstances = listRunningInstances();
  if (liveInstances.length > 1) {
    throw new Error(
      [
        'station upgrade is blocked because this checkout has multiple live Station instances sharing build artifacts.',
        'Stop the sibling instances first or rerun from a different checkout.',
        ...liveInstances.map((record) => `  - ${describeInstance(record)}`),
      ].join('\n'),
    );
  }
  if (liveInstances.length === 1) {
    stopRecord(liveInstances[0], false);
  }

  const { gitRoot, branch } = resolveGitInfo(CWD);

  try {
    execSync(`git rev-parse --abbrev-ref ${branch}@{u}`, {
      cwd: gitRoot,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch {
    try {
      execSync('git remote get-url origin', {
        cwd: gitRoot,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      console.log('Configuring upstream tracking...');
      execSync(`git fetch origin ${branch} --quiet`, {
        cwd: gitRoot,
        timeout: 15000,
        windowsHide: true,
      });
      execSync(`git branch --set-upstream-to=origin/${branch} ${branch}`, {
        cwd: gitRoot,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch {
      console.error(
        'No upstream configured and no origin remote found. Cannot upgrade.',
      );
      process.exit(1);
    }
  }

  console.log('Pulling latest...');
  execSync('git pull', { cwd: gitRoot, stdio: 'inherit', windowsHide: true });

  const installerUnavailable = ownedDependencyInstallerUnavailable(gitRoot);
  if (installerUnavailable !== null) {
    throw new Error(
      `station upgrade cannot install dependencies: ${installerUnavailable}.\n` +
        'The pulled tree does not carry this repository\'s owned dependency lifecycle, and a raw "npm install" is not a substitute — this workspace installs through a pinned pnpm and arms only reviewed lifecycle hooks.\n' +
        'The pull already landed; nothing was rebuilt. Any Station instance this checkout was running was stopped for the upgrade, and the previous build is untouched, so "station start" relaunches that older build against the newly pulled sources until a rebuild succeeds. Check out a tree that carries the lifecycle and rerun "station upgrade".',
    );
  }

  console.log('\nInstalling dependencies...');
  execSync(UPGRADE_DEPENDENCY_INSTALL_COMMAND, {
    cwd: gitRoot,
    stdio: 'inherit',
    windowsHide: true,
  });

  console.log('\nRebuilding...');
  // station#2671: build through buildApplication(), never raw `npm run
  // build:*`. The raw builds skip the candidate/promotion pipeline and so
  // never refresh dist-server/station-build.json — the supervisor then pins
  // STATION_BUILD_SHA to the stale manifest sha while the rebuilt bundle
  // reports its baked banner sha, and `waitForIdentity` kill-loops every boot
  // with "managed boot identity mismatch" until someone runs `station build`.
  // buildApplication() resolves the default instance's build paths
  // (dist-server/dist-ui), writes the manifest, and validates+promotes
  // atomically, keeping the manifest sha and the baked sha in lockstep.
  await buildApplication(buildOptions);

  console.log('\n  ✓ Upgraded');
  console.log('  Plugins unchanged. Run "station start" to launch.');
  reportSchedulingPolicyUpgradeGuidance(
    resolveLifecycleHomeTarget({ baseDir: options.baseDir }).projectHome,
  );
}
