/**
 * Composition root for the Browser pane's server side on a personal host
 * (#90 lane C): acquisition, the per-Project session registry, and a
 * Chromium host factory bound to this Station's listener set.
 */

import { findRunning } from '@kontourai/station-shared/instance-registry';
import { errorMessage } from '../../utils/error-message.js';
import { createLogger } from '../../utils/logger.js';
import type { LiveSurfaceRegistry } from '../live-surface/registry.js';
import type { MediaToolsResolver } from '../media-tools/media-tools-resolver.js';
import type { RecordingLimiter } from '../projects/recording-limiter.js';
import { encodeBrowserRecording } from '../projects/task-browser-recording.js';
import type { BrowserProjectAuthorizer } from './browser-access.js';
import type { BrowserConsoleSnapshot } from './browser-console-log.js';
import type { BrowserFit } from './browser-fit.js';
import {
  type BrowserHost,
  createLocalBrowserHostResolver,
} from './browser-host.js';
import { BrowserHumanRecording } from './browser-human-recording.js';
import { BrowserLiveSurfaces } from './browser-live-surfaces.js';
import { LocalTargetStore } from './browser-local-targets.js';
import type { BrowserNetworkSnapshot } from './browser-network-log.js';
import { BrowserProjectSettingsStore } from './browser-project-settings.js';
import {
  type BrowserProfile,
  type BrowserSessionActor,
  BrowserSessionRegistry,
} from './browser-session-registry.js';
import { ChromiumAcquisition } from './chromium-acquisition.js';
import type {
  AnswerDialogResult,
  PendingJavaScriptDialog,
} from './chromium-screencast-producer.js';
import type { EgressPolicy } from './egress-policy.js';
import {
  BrowserHostExitedError,
  ChromiumServerHost,
} from './hosts/chromium-server-host.js';
import { LocalPortScanner } from './local-port-scanner.js';
import {
  deriveStationListeners,
  isStationSelfUrl,
  localInterfaceAddresses,
  type StationInstancePorts,
  type StationListeners,
} from './station-listeners.js';

const logger = createLogger({ name: 'browser-service' });

/** Re-read the instance registry at most this often (per connection check). */
const INSTANCE_REFRESH_MS = 2_000;

export interface BrowserServiceOptions {
  stationHome: string;
  serverPort: number;
  consentPort?: number;
  /** The resolved allowed-origin list (`resolveConfiguredRuntimeOrigins`). */
  configuredOrigins: readonly string[];
  networkPreviewEnabled?: () => boolean;
  recordingResolver?: Pick<MediaToolsResolver, 'resolveFfmpeg'>;
  recordingLimiter?: RecordingLimiter;
  experienceEnabled?: () => boolean;
  /** Whether a Project exists and is not being deleted, by its id. */
  projectExists?: (projectId: string) => boolean;
  /**
   * More Station-owned listener ports, read LIVE on every check and never
   * cached: the managed device hub and its stream helpers (#1970), whose
   * ports change on every restart.
   */
  extraListenerPorts?: () => readonly number[];
  /**
   * Where live sessions publish their screencast surfaces, and who may reach
   * them (D5 + D7). Absent: sessions run with no live view.
   */
  liveSurfaces?: {
    registry: Pick<LiveSurfaceRegistry, 'register' | 'get'>;
    authorizeProject: BrowserProjectAuthorizer;
  };
}

export interface BrowserService {
  humanRecordings?: BrowserHumanRecording;
  registry: BrowserSessionRegistry;
  acquisition: ChromiumAcquisition;
  localTargets: LocalTargetStore;
  /** Per-Project browser permissions (D4 `browserEvaluate`). */
  projectSettings: BrowserProjectSettingsStore;
  portScanner: LocalPortScanner;
  listeners(): StationListeners;
  /** The live-surface id of a live session, when live surfaces are wired. */
  surfaceIdFor(browserSessionId: string): string | undefined;
  /** The page's size follows the pane of the person in control. */
  fit?: BrowserFit;
  /** A dialog the session's page holds for a person (live surfaces only). */
  pendingDialogFor(
    browserSessionId: string,
  ): PendingJavaScriptDialog | undefined;
  /** A person's answer to that dialog; `no-dialog` without live surfaces. */
  answerDialog(
    browserSessionId: string,
    dialogId: string,
    answer: { accept: boolean; promptText?: string },
    actor: BrowserSessionActor,
  ): Promise<AnswerDialogResult>;
  /** The session page's console, newer than `after` (live surfaces only). */
  consoleFor(
    browserSessionId: string,
    after?: number,
  ): (BrowserConsoleSnapshot & { generation: number }) | undefined;
  networkFor(
    browserSessionId: string,
    after?: number,
    limit?: number,
  ): Promise<BrowserNetworkSnapshot | undefined>;
  /**
   * Close and delete what the browser keeps for a Project: every person's
   * profile (cookies, logins, page storage), its sessions, local addresses
   * and settings. Call it while `projectExists` already answers false, or an
   * open right after it would start a new profile. It rejects while anything
   * is left; call it again then, also after a restart.
   */
  removeProject(projectId: string): Promise<void>;
  shutdown(): Promise<void>;
}

/**
 * Other Station instances registered in this home. A registry that cannot be
 * read contributes nothing (logged): this Station's own listeners are always
 * blocked regardless, and refusing all browsing because a sibling's registry
 * file is damaged would be the wrong failure.
 */
function readOtherInstances(
  stationHome: string,
  serverPort: number,
): StationInstancePorts[] {
  try {
    return findRunning(stationHome)
      .filter((instance) => instance.port !== serverPort)
      .map((instance) => ({
        port: instance.port,
        ...(instance.uiPort !== undefined ? { uiPort: instance.uiPort } : {}),
        ...(instance.consentPort !== undefined
          ? { consentPort: instance.consentPort }
          : {}),
      }));
  } catch (error) {
    logger.warn(
      'browser: instance registry unreadable; blocking this Station only',
      {
        error: String(error),
      },
    );
    return [];
  }
}

export function createBrowserService(
  options: BrowserServiceOptions,
): BrowserService {
  const acquisition = new ChromiumAcquisition(options.stationHome);
  let cached: { at: number; listeners: StationListeners } | undefined;
  const baseListeners = (): StationListeners => {
    const now = Date.now();
    if (!cached || now - cached.at > INSTANCE_REFRESH_MS) {
      cached = {
        at: now,
        listeners: deriveStationListeners({
          serverPort: options.serverPort,
          consentPort: options.consentPort,
          configuredOrigins: options.configuredOrigins,
          otherInstances: readOtherInstances(
            options.stationHome,
            options.serverPort,
          ),
        }),
      };
    }
    return cached.listeners;
  };
  const listeners = (): StationListeners =>
    withExtraListenerPorts(baseListeners(), options.extraListenerPorts?.());
  const localTargets = new LocalTargetStore(options.stationHome);
  const projectSettings = new BrowserProjectSettingsStore(options.stationHome);
  const registry = new BrowserSessionRegistry({
    stationHome: options.stationHome,
    ...(options.experienceEnabled
      ? { experienceEnabled: options.experienceEnabled }
      : {}),
    ...(options.projectExists ? { projectExists: options.projectExists } : {}),
    isStationAddress: (url) =>
      isStationSelfUrl(url, listeners(), localInterfaceAddresses()),
    // #90 D13: the resolver is the one path to a host; local only today.
    hostResolver: createLocalBrowserHostResolver((request): BrowserHost => {
      const profile: Pick<BrowserProfile, 'projectId' | 'reach'> = {
        projectId: request.projectId,
        reach: request.principalKey === 'operator' ? 'operator' : 'project',
      };
      const executablePath = acquisition.resolveExecutable();
      if (!executablePath) {
        throw new BrowserHostExitedError(
          `no Chromium is available (${acquisition.status().state})`,
        );
      }
      return new ChromiumServerHost({
        executablePath,
        faviconEnabled: options.experienceEnabled,
        egressPolicy: egressPolicyFor(profile, listeners, localTargets),
        onEvent: (event) => {
          if (event.kind === 'launch-failed')
            logger.warn('browser: Chromium could not start', {
              projectId: profile.projectId,
              reach: profile.reach,
              ...event,
            });
          if (
            event.kind === 'request-blocked' ||
            event.kind === 'egress-refused'
          )
            logger.info('browser: request refused', {
              projectId: profile.projectId,
              reach: profile.reach,
              ...event,
            });
        },
      });
    }),
  });
  const surfaces = options.liveSurfaces
    ? new BrowserLiveSurfaces({
        sessions: registry,
        surfaces: options.liveSurfaces.registry,
        authorizeProject: options.liveSurfaces.authorizeProject,
        networkPreviewEnabled: options.networkPreviewEnabled,
        ...(options.experienceEnabled
          ? { experienceEnabled: options.experienceEnabled }
          : {}),
        onError: (message, error) =>
          logger.warn(`browser: ${message}`, {
            error: errorMessage(error),
          }),
      })
    : undefined;
  const humanRecordings =
    surfaces && options.liveSurfaces && options.recordingResolver
      ? new BrowserHumanRecording({
          registry,
          surfaces: options.liveSurfaces.registry,
          surfaceIdFor: (id) => surfaces.surfaceIdFor(id),
          resolver: options.recordingResolver,
          encode: encodeBrowserRecording,
          limiter: options.recordingLimiter,
        })
      : undefined;
  return {
    ...(humanRecordings ? { humanRecordings } : {}),
    registry,
    acquisition,
    localTargets,
    projectSettings,
    portScanner: new LocalPortScanner(() => listeners().ports),
    listeners,
    surfaceIdFor: (browserSessionId) =>
      surfaces?.surfaceIdFor(browserSessionId),
    ...(surfaces ? { fit: surfaces.fit } : {}),
    pendingDialogFor: (browserSessionId) =>
      surfaces?.pendingDialogFor(browserSessionId),
    answerDialog: async (browserSessionId, dialogId, answer, actor) =>
      surfaces
        ? surfaces.answerDialog(browserSessionId, dialogId, answer, actor)
        : { ok: false, code: 'no-dialog' },
    consoleFor: (browserSessionId, after) =>
      surfaces?.consoleFor(browserSessionId, after),
    networkFor: async (browserSessionId, after, limit) =>
      surfaces?.networkFor(browserSessionId, after, limit),
    removeProject: async (projectId) => {
      await registry.removeProjectProfiles(projectId);
      localTargets.removeProject(projectId);
      projectSettings.removeProject(projectId);
    },
    shutdown: async () => {
      await humanRecordings?.dispose();
      // Surfaces first: no viewer keeps streaming from a browser being shut.
      await surfaces?.dispose();
      await registry.shutdown();
    },
  };
}

/** Union a live set of extra Station-owned ports into the listener set. */
export function withExtraListenerPorts(
  base: StationListeners,
  extra: readonly number[] | undefined,
): StationListeners {
  const valid = (extra ?? []).filter(
    (port) => Number.isInteger(port) && port >= 1 && port <= 65_535,
  );
  if (valid.length === 0) return base;
  return {
    ports: [...new Set([...base.ports, ...valid])].sort((a, b) => a - b),
    hostnames: base.hostnames,
  };
}

/**
 * The egress policy for one profile's browser (D7): operator profiles get
 * full reach minus Station listeners; every other profile public addresses
 * plus the Project's registered local targets, read live per connection.
 */
export function egressPolicyFor(
  profile: Pick<BrowserProfile, 'projectId' | 'reach'>,
  listeners: () => StationListeners,
  localTargets: Pick<LocalTargetStore, 'list'>,
): EgressPolicy {
  return {
    listeners,
    interfaceAddresses: localInterfaceAddresses,
    reach:
      profile.reach === 'operator'
        ? { kind: 'operator' }
        : {
            kind: 'project',
            localTargets: () => localTargets.list(profile.projectId),
          },
  };
}

/** `STATION_CONSENT_PORT` when set to a valid port (else the +3 default). */
export function configuredConsentPort(
  env: NodeJS.ProcessEnv = process.env,
): number | undefined {
  const raw = env.STATION_CONSENT_PORT;
  if (raw === undefined) return undefined;
  const port = Number.parseInt(raw, 10);
  return Number.isInteger(port) && port >= 1 && port <= 65_535
    ? port
    : undefined;
}
