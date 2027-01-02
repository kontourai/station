import {
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
  decodeDevicePairingPayload,
  encodeDevicePairingPayload,
  exchangeDevicePairing,
  knownOperatorCli,
  requestCurrentStationAccess,
} from '@kontourai/station-connect/device-pairing';
import {
  encodeBrowserPairingLink,
  encodePairingDeepLink,
  PAIRING_LINK_REMEDY,
  type PairingDeepLinkChannel,
} from '@kontourai/station-connect/pairing-deep-link';
import type {
  DevicePairingOffer,
  StationProfileCredentialRef,
  StationProfileSetupSource,
} from '@kontourai/station-contracts';
import {
  buildStationProofMessage,
  DEFAULT_PAIRING_SCOPE_PRESET,
  deviceRequestedExtraScopes,
  MATCH_NUMBER_PATTERN,
  PAIRING_SCOPE_DESCRIPTIONS,
  PAIRING_SCOPES,
  type PairingScope,
  PUBLIC_STATION_PROOF_PATH,
  pairingScopePresetString,
  parsePairingScope,
  STATION_PROOF_PROTOCOL_VERSION,
  unchosenApprovalScope,
} from '@kontourai/station-contracts/environment-security';
import {
  formatMatchNumber,
  normalizeMatchNumberEntry,
  pairingApprovalCopy,
  pairingStateCopy,
  pairingUpgradeCopy,
} from '@kontourai/station-contracts/pairing-copy';
import { pairingLoginRefusal } from '@kontourai/station-contracts/pairing-login-copy';
import { authenticatedFetch } from '@kontourai/station-sdk/client';
import {
  activeLocalStationPath,
  readActiveLocalStation,
} from '@kontourai/station-shared/active-local-station';
import { readExistingEnvironmentSecurityRecord } from '@kontourai/station-shared/environment-security-record';
import { acquireStationHomeRuntimeLease } from '@kontourai/station-shared/station-home-lifecycle';
import { ensureStationHomeSchemaSync } from '@kontourai/station-shared/station-home-schema';
import { homeIsLocked } from '@kontourai/station-supervisor/home-lock';
import {
  lastFailedStart,
  START_FAILED_ADVICE,
} from '@kontourai/station-supervisor/start-record';
import {
  ENVIRONMENT_ACCESS_ACTIONS,
  environmentAccessRoute,
} from '../environment-access-actions.js';
import {
  LOCAL_FILES_HOME_ADVICE,
  normalizeEnvironmentArgsForParsing,
  refuseRuntimeSelectors,
  STATION_TARGET_ADVICE,
} from './cli-runtime-state.js';
import {
  type ApiBaseSource,
  configureApiCredential,
  describeApiError,
  parseCoreArgs,
  printJson,
  type ResolvedApiBase,
  rememberResolvedApiBase,
  requestJson,
  requirePositional,
  resolveApiBase,
  resolveApiBaseDetailed,
  withRequestTimeout,
} from './core-api.js';
import {
  type DeviceAccessOperatorChannel,
  parseDeviceRemovalArgs,
  parseDeviceScopeArgs,
  renderGrantableScopes,
  requireDeviceRemovalApproval,
  runDeviceRemoveCommand,
  runDeviceRevokeCommand,
  runDeviceScopeCommand,
  runDevicesCommand,
} from './device-access.js';
import { PEOPLE_USAGE, runPeopleCommand } from './environment-people.js';
import { DEFAULT_SERVER_PORT } from './helpers.js';
import {
  assertOutsideClientsAvailable,
  runOutsideClientsCommand,
} from './outside-clients.js';
import { openOutsideHostChannel } from './outside-host-channel.js';
import {
  collectPairingFlags,
  pairingBooleanFlag,
  pairingValueFlag,
} from './pairing-flags.js';
import {
  assertCredentialTransportAllowed,
  getProfileCredentialStore,
  isCliHostCredentialRef,
  newPairingCredentialRef,
  type ProfileCredentialStore,
} from './profile-credentials.js';
import {
  assertValidProfileName,
  findProfile,
  isCredentialRefReferenced,
  normalizeProfileEndpoint,
  readProfileStore,
  registerPairedProfile,
  selectPairedProfileAsDefault,
  suggestProfileName,
} from './profile-store.js';
import {
  resolveTailscaleOfferEndpoint,
  type TailscaleOfferDependencies,
  type TailscaleOfferEndpoint,
} from './tailscale-serve.js';
import { terminalSafeJson, terminalSafeText } from './terminal-safe.js';

/** Injectable device-pairing dependencies (real implementations by default). */
export interface AccessRequestDependencies {
  requestAccess?: typeof requestCurrentStationAccess;
  exchangePairing?: typeof exchangeDevicePairing;
  credentialStore?: ProfileCredentialStore;
  /** Sleep between exchange polls; injected so tests advance instantly. */
  sleep?: (ms: number) => Promise<void>;
  /** Monotonic clock in ms; injected so tests control the timeout budget. */
  now?: () => number;
  /** Local device hostname; injected for a deterministic default device name. */
  hostname?: () => string;
  /** Records paired secret-free saved Station metadata; injected for isolated tests. */
  registerProfile?: typeof registerPairedProfile;
  /** Creates the one immutable keyring ref owned by this pairing attempt. */
  createCredentialRef?: (environmentId: string) => StationProfileCredentialRef;
  /** Test seam for deterministic transaction interleavings. */
  beforeRegisterProfile?: () => Promise<void>;
}

/** Injectable host-offer dependencies; production always uses local process state. */
export interface EnvironmentOfferDependencies {
  readActiveLocalStation?: typeof readActiveLocalStation;
  renderQr?: (payload: string) => Promise<string>;
  tailscale?: TailscaleOfferDependencies;
}

/** Default seconds the requester waits for host approval before giving up. */
const DEFAULT_PAIRING_TIMEOUT_SECONDS = 300;
/** Seconds between exchange polls while a request is still pending. */
const PAIRING_POLL_INTERVAL_SECONDS = 2;
const ACCESS_REQUEST_FLAGS = [
  'api-base',
  'station',
  'device-name',
  'timeout',
  'force',
] as const;

export interface EnvironmentSecuritySnapshot {
  schemaVersion: number;
  environmentId: string;
  credential: string;
}

export interface EnvironmentSecurityServiceLike {
  initialize(): Promise<EnvironmentSecuritySnapshot>;
  /** Reads a saved Station's existing identity without bootstrapping its home. */
  readExistingRecord(): Promise<EnvironmentSecuritySnapshot>;
  rotateCredential(): Promise<EnvironmentSecuritySnapshot>;
  resetEnvironment(): Promise<EnvironmentSecuritySnapshot>;
}

export type EnvironmentSecurityServiceFactory = (
  projectHome: string,
) => EnvironmentSecurityServiceLike;

/**
 * station#1123 slice 2: the CLI-visible shape of `PeerCredentialStore`
 * (`src-server/services/peers/peer-credential-store.ts`) — declared locally,
 * never imported from `src-server`, matching how `EnvironmentSecurityServiceLike`
 * above keeps this publishable package decoupled from the server's real
 * implementation. `summaryLike.credential` is deliberately absent: the store
 * never returns the secret back out through `upsert`/`list`.
 */
export interface PeerCredentialSummaryLike {
  environmentId: string;
  apiBase: string;
  scope: string;
  label: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface PeerCredentialStoreLike {
  list(): PeerCredentialSummaryLike[];
  upsert(input: {
    environmentId: string;
    apiBase: string;
    scope: string;
    credential: string;
    label?: string;
  }): Promise<PeerCredentialSummaryLike>;
  remove(environmentId: string): Promise<boolean>;
}

export type PeerCredentialStoreFactory = (
  projectHome: string,
) => PeerCredentialStoreLike;

/**
 * station#1123 slice 2 review fix (MEDIUM, PR #1178): the CLI-visible shape
 * of `SshEnvironmentProfileStore` (`src-server/services/ssh/ssh-environment-
 * profile-store.ts`), declared locally for the same decoupling reason as
 * {@link PeerCredentialStoreLike} above. Used ONLY to warn `peers add` when
 * the `environmentId` being provisioned already has an SSH profile —
 * `resolveTarget` (`station-control-delegation.ts`) tries SSH first and
 * only falls back to a peer credential when no SSH profile matches, so a
 * credential provisioned for an SSH-known environment would otherwise be
 * silently unenforced (and the request would keep going over the SSH
 * tunnel with no Authorization header at all — full loopback trust, MORE
 * privileged than whatever scope the operator thought they were granting).
 */
export interface SshEnvironmentProfileSummaryLike {
  environmentId: string | null;
}

export interface SshEnvironmentProfileStoreLike {
  initialize(): Promise<void>;
  list(): readonly SshEnvironmentProfileSummaryLike[];
}

export type SshEnvironmentProfileStoreFactory = (
  projectHome: string,
) => SshEnvironmentProfileStoreLike;

/**
 * Fetches JSON from an operator endpoint. The result is deliberately `unknown`:
 * this seam performs no validation, so it cannot honestly promise a caller's
 * chosen shape. Every call site parses the payload before use.
 */
type OperatorJsonRequest = (
  apiBase: string,
  path: string,
  init?: RequestInit,
) => Promise<unknown>;

interface EnvironmentCommandDependencies {
  createService?: EnvironmentSecurityServiceFactory;
  /** station#1123 slice 2: local operator-only peer-credential provisioning. */
  createPeerCredentialStore?: PeerCredentialStoreFactory;
  /**
   * station#1123 slice 2 review fix (MEDIUM): SSH-profile awareness for the
   * `peers add` precedence warning. Optional — when omitted (e.g. an older
   * test harness), the warning is simply skipped rather than the command
   * failing; `./station`'s real wiring always provides it.
   */
  createSshEnvironmentProfileStore?: SshEnvironmentProfileStoreFactory;
  projectHome: string;
  credentialStore?: ProfileCredentialStore;
  request?: OperatorJsonRequest;
  stdout?: (value: string) => void;
  stderr?: (value: string) => void;
  isInteractive?: boolean;
  confirm?: (question: string) => Promise<boolean>;
  readNumber?: (question: string) => Promise<string>;
  /** Device-pairing overrides for `environment access request` (tests only). */
  pairing?: AccessRequestDependencies;
  /** Host-pairing offer overrides for deterministic CLI tests. */
  offer?: EnvironmentOfferDependencies;
}

const USAGE = `Usage:
  station environment show
  station environment credential show
  station environment credential rotate [--force]
  station environment reset [--force]
  station environment identity [show] [--json] [--api-base=<loopback-url>|--station=<name>]
  station environment identity rotate [--force] [--api-base=<loopback-url>|--station=<name>]
${ENVIRONMENT_ACCESS_ACTIONS.map(({ usage }) => `  ${usage}`).join('\n')}
  station environment outside-clients <command> (not yet available; #4115)
  station environment operator passkeys [list] [--json] [--api-base=<loopback-url>|--station=<name>]
  station environment operator passkeys approve <code> [--device=<id-prefix>] [--api-base=<loopback-url>|--station=<name>]
  station environment operator passkeys deny <code> [--api-base=<loopback-url>|--station=<name>]
  station environment operator passkeys revoke <passkey-id> [--api-base=<loopback-url>|--station=<name>]
${PEOPLE_USAGE.map((line) => `  ${line}`).join('\n')}
  station environment offer [--scope=<scope,…>] [--require-approval|--my-device|--bind-person] [--browser-url=<web-origin>] [--client-channel=<stable|nightly>] [--tailscale] [--tailscale-serve-port=<port>] [--payload-only] [--advertise-url=<url>]
  station environment hosts [--api-base=<url>]
  station environment list [--api-base=<url>]
  station environment show <id> [--api-base=<url>]
  station environment add --ssh=<host> --project=<remote-path> [--name=<name>] [--remote-port=<n>] [--managed] [--api-base=<url>]
  station environment connect <id> [--api-base=<url>]
  station environment stop <id> [--api-base=<url>]
  station environment remove <id> [--api-base=<url>]
  station environment peers list
  station environment peers add --environment-id=<id> --api-base=<peer-url> --credential=<token> --scope=<space-delimited-scope> [--label=<name>]
  station environment peers remove <environment-id>`;

function usageError(): Error {
  return new Error(USAGE);
}

async function confirmDestructiveAction(
  force: boolean,
  action: string,
  dependencies: EnvironmentCommandDependencies,
): Promise<boolean> {
  if (force) return true;
  if (!dependencies.isInteractive) {
    throw new Error(
      `${action} is destructive and requires --force when stdin is non-interactive.`,
    );
  }
  if (!dependencies.confirm) {
    throw new Error(`${action} requires an interactive confirmation handler.`);
  }
  return dependencies.confirm(`${action}. Continue?`);
}

/**
 * Runs local operator-only environment identity and credential lifecycle
 * commands. The service is injected so the publishable CLI package does not
 * own or duplicate the server's security persistence implementation.
 */
export async function runEnvironmentCommand(
  args: string[],
  dependencies: EnvironmentCommandDependencies,
): Promise<void> {
  const stdout = dependencies.stdout ?? console.log;
  const stderr = dependencies.stderr ?? console.error;
  // Keep stderr injectable as part of the command's explicit no-secret I/O
  // boundary even though expected command paths currently do not write to it.
  void stderr;

  const local = parseCoreArgs(args);
  const [verb, detail] = local.positionals;
  const usesFiles =
    verb === 'credential' || verb === 'reset' || (verb === 'show' && !detail);
  refuseRuntimeSelectors(
    local.flags,
    usesFiles ? LOCAL_FILES_HOME_ADVICE : STATION_TARGET_ADVICE,
  );

  if (args.length === 1 && args[0] === 'show') {
    const snapshot = await readOwnRecord(dependencies);
    stdout(
      JSON.stringify({
        schemaVersion: snapshot.schemaVersion,
        environmentId: snapshot.environmentId,
        credential: 'configured',
      }),
    );
    return;
  }

  if (args.length === 2 && args[0] === 'credential' && args[1] === 'show') {
    const snapshot = await readOwnRecord(dependencies);
    stdout(snapshot.credential);
    return;
  }

  const isRotation =
    args[0] === 'credential' &&
    args[1] === 'rotate' &&
    args.slice(2).every((arg) => arg === '--force') &&
    args.filter((arg) => arg === '--force').length <= 1;
  if (isRotation) {
    const service = requireSecurityService(dependencies);
    const confirmed = await confirmDestructiveAction(
      args.includes('--force'),
      'Rotate the Station environment credential',
      dependencies,
    );
    if (!confirmed) {
      stdout('Cancelled.');
      return;
    }
    const snapshot = await service.rotateCredential();
    stdout(snapshot.credential);
    return;
  }

  const isReset =
    args[0] === 'reset' &&
    args.slice(1).every((arg) => arg === '--force') &&
    args.filter((arg) => arg === '--force').length <= 1;
  if (isReset) {
    const service = requireSecurityService(dependencies);
    const confirmed = await confirmDestructiveAction(
      args.includes('--force'),
      'Reset the Station environment identity and credential',
      dependencies,
    );
    if (!confirmed) {
      stdout('Cancelled.');
      return;
    }
    const snapshot = await service.resetEnvironment();
    stdout(
      JSON.stringify({
        schemaVersion: snapshot.schemaVersion,
        environmentId: snapshot.environmentId,
        credential: 'rotated',
      }),
    );
    return;
  }

  if (args[0] === 'outside-clients') {
    assertOutsideClientsAvailable();
    await runOutsideClientsCommand(args.slice(1), {
      write: stdout,
      confirm: dependencies.isInteractive ? dependencies.confirm : undefined,
      openChannel: async () => {
        const parsed = parseCoreArgs(normalizeEnvironmentArgsForParsing(args));
        const local = await openLocalOperatorChannel(
          parsed,
          'outside-clients',
          dependencies,
        );
        const profile = local.resolved.station
          ? findProfile(local.resolved.station)
          : undefined;
        const home = profile?.localService?.baseDir ?? dependencies.projectHome;
        if (!home)
          throw new Error(
            'Outside-client administration requires this Station’s explicit local home.',
          );
        return openOutsideHostChannel({
          home,
          apiBase: local.apiBase,
          request: dependencies.request ?? requestBareJson,
          credentialStore:
            dependencies.credentialStore ?? getProfileCredentialStore(),
        });
      },
    });
    return;
  }
  if (args[0] === 'people') {
    const parsed = parseCoreArgs(normalizeEnvironmentArgsForParsing(args));
    await runPeopleCommand(parsed.positionals.slice(1), parsed.flags, {
      write: stdout,
      isInteractive: dependencies.isInteractive === true,
      confirm: dependencies.confirm,
      readLine: dependencies.readNumber ?? readTerminalAnswer,
      openChannel: async () =>
        (await openLocalOperatorChannel(parsed, 'people', dependencies))
          .requestOperatorJson,
    });
    return;
  }
  if (await runAccessRequestCommand(args, dependencies)) return;
  if (await runEnvironmentOfferCommand(args, dependencies)) return;
  if (await runLocalAccessCommand(args, dependencies)) return;
  if (await runOperatorPasskeysCommand(args, dependencies)) return;
  if (await runHostIdentityCommand(args, dependencies)) return;
  if (await runPeerCredentialCommand(args, dependencies)) return;
  if (await runSshEnvironmentCommand(args)) return;

  throw usageError();
}

function parseDevicePairingOffer(value: unknown): DevicePairingOffer {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Station returned an invalid device pairing offer.');
  }
  const offer = value as Partial<DevicePairingOffer>;
  if (
    typeof offer.protocolVersion !== 'number' ||
    typeof offer.environmentId !== 'string' ||
    typeof offer.offerId !== 'string' ||
    typeof offer.challenge !== 'string' ||
    typeof offer.endpoint !== 'string' ||
    typeof offer.scope !== 'string' ||
    typeof offer.expiresAt !== 'number'
  ) {
    throw new Error('Station returned an invalid device pairing offer.');
  }
  const payload = encodeDevicePairingPayload(offer as DevicePairingOffer);
  if (!decodeDevicePairingPayload(payload)) {
    throw new Error('Station returned an unusable device pairing offer.');
  }
  return offer as DevicePairingOffer;
}

async function renderTerminalQr(payload: string): Promise<string> {
  const { default: QRCode } = await import('qrcode');
  return QRCode.toString(payload, {
    type: 'terminal',
    small: true,
    errorCorrectionLevel: 'M',
  });
}

interface EnvironmentOfferInvocation {
  tailscale: boolean;
  tailscaleServePort?: number;
  payloadOnly: boolean;
  advertiseUrl?: string;
  clientChannel: Exclude<PairingDeepLinkChannel, 'dev'>;
  scope?: string;
  requireApproval: boolean;
  myDevice?: boolean;
  browserUrl?: string;
}

interface VerifiedLocalOfferHost {
  apiBase: string;
  snapshot: EnvironmentSecuritySnapshot;
  request: OperatorJsonRequest;
}

function parseEnvironmentOfferInvocation(
  args: string[],
): EnvironmentOfferInvocation | null {
  const normalizedArgs = normalizeEnvironmentArgsForParsing(args);
  const tailscaleFlags = normalizedArgs.filter(
    (arg) => arg === '--tailscale' || arg.startsWith('--tailscale='),
  );
  const servePortFlags = normalizedArgs.filter(
    (arg) =>
      arg === '--tailscale-serve-port' ||
      arg.startsWith('--tailscale-serve-port='),
  );
  if (tailscaleFlags.length > 1 || servePortFlags.length > 1) {
    throw usageError();
  }
  const parsed = parseCoreArgs(normalizedArgs);
  if (parsed.positionals[0] !== 'offer') return null;
  if (
    parsed.positionals.length !== 1 ||
    !allowedFlags(parsed.flags, [
      'tailscale',
      'tailscale-serve-port',
      'payload-only',
      'advertise-url',
      'client-channel',
      'scope',
      'require-approval',
      'my-device',
      'bind-person',
      'browser-url',
    ]) ||
    (parsed.flags['my-device'] !== undefined &&
      parsed.flags['my-device'] !== true) ||
    (parsed.flags['bind-person'] !== undefined &&
      parsed.flags['bind-person'] !== true) ||
    [
      parsed.flags['payload-only'],
      parsed.flags['require-approval'],
      parsed.flags['my-device'],
      parsed.flags['bind-person'],
    ].filter(Boolean).length > 1 ||
    (parsed.flags.tailscale !== undefined && parsed.flags.tailscale !== true) ||
    (parsed.flags['require-approval'] !== undefined &&
      parsed.flags['require-approval'] !== true) ||
    (parsed.flags['payload-only'] !== undefined &&
      parsed.flags['payload-only'] !== true)
  ) {
    throw usageError();
  }
  const advertiseUrl = parsed.flags['advertise-url'];
  const browserUrl = parsed.flags['browser-url'];
  if (browserUrl !== undefined) {
    if (typeof browserUrl !== 'string') throw usageError();
    encodeBrowserPairingLink({ payload: '', browserUrl });
  }
  const clientChannel = parsed.flags['client-channel'];
  if (
    clientChannel !== undefined &&
    clientChannel !== 'stable' &&
    clientChannel !== 'nightly'
  ) {
    throw usageError();
  }
  const tailscaleServePort = parsed.flags['tailscale-serve-port'];
  if (
    tailscaleServePort !== undefined &&
    (!parsed.flags.tailscale ||
      typeof tailscaleServePort !== 'string' ||
      !/^[1-9][0-9]*$/.test(tailscaleServePort) ||
      !Number.isSafeInteger(Number(tailscaleServePort)) ||
      Number(tailscaleServePort) > 65535)
  ) {
    throw usageError();
  }
  if (advertiseUrl !== undefined) {
    if (
      typeof advertiseUrl !== 'string' ||
      new URL(advertiseUrl).origin !== advertiseUrl
    ) {
      throw usageError();
    }
  }
  const scope =
    typeof parsed.flags.scope === 'string'
      ? parsed.flags.scope.split(',').join(' ')
      : undefined;
  if (
    parsed.flags.scope !== undefined &&
    (!scope || !parsePairingScope(scope)?.length)
  ) {
    throw usageError();
  }
  if (
    parsed.flags['payload-only'] === true &&
    (scope || parsed.flags['require-approval'])
  ) {
    throw usageError();
  }
  return {
    requireApproval: parsed.flags['require-approval'] === true,
    myDevice: parsed.flags['my-device']
      ? true
      : parsed.flags['bind-person']
        ? false
        : undefined,
    ...(typeof browserUrl === 'string' ? { browserUrl } : {}),
    ...(scope ? { scope } : {}),
    tailscale: parsed.flags.tailscale === true,
    ...(tailscaleServePort !== undefined
      ? { tailscaleServePort: Number(tailscaleServePort) }
      : {}),
    payloadOnly: parsed.flags['payload-only'] === true,
    clientChannel: clientChannel ?? 'stable',
    ...(advertiseUrl ? { advertiseUrl } : {}),
  };
}

/**
 * Resolve and authenticate the local listener before any publication change
 * or credential-bearing request. Keeping this phase whole makes the security
 * ordering structural rather than dependent on call-site interleaving.
 */
async function verifyLocalOfferHost(
  dependencies: EnvironmentCommandDependencies,
): Promise<VerifiedLocalOfferHost> {
  const activeLocal =
    dependencies.offer?.readActiveLocalStation ?? readActiveLocalStation;
  // The offer must discover the listener belonging to the resolved lifecycle
  // home, not whichever channel happened to be selected when this module was
  // loaded. Stable/beta installs deliberately have separate homes.
  const apiBase = activeLocal({
    path: activeLocalStationPath(dependencies.projectHome),
  });
  if (!apiBase || !isLoopbackApiBase(apiBase)) {
    throw new Error(
      'No running local Station was discovered. Start this Station first, then rerun `station environment offer` from its host.',
    );
  }

  const request = dependencies.request ?? requestBareJson;
  const snapshot = await readOwnRecord(dependencies);
  const handshake = await request(apiBase, '/.well-known/station/v1');
  if (
    !handshake ||
    typeof handshake !== 'object' ||
    Array.isArray(handshake) ||
    (handshake as { environmentId?: unknown }).environmentId !==
      snapshot.environmentId
  ) {
    throw new Error(
      'The discovered loopback listener does not match this Station home. Check STATION_HOME and restart the local Station before offering a pairing code.',
    );
  }

  const nonce = randomBytes(32).toString('base64url');
  const proof = await request(apiBase, PUBLIC_STATION_PROOF_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      protocolVersion: STATION_PROOF_PROTOCOL_VERSION,
      nonce,
    }),
  });
  if (!verifyLocalStationProof(snapshot, nonce, proof)) {
    throw new Error(
      'The loopback listener could not prove it owns this Station environment. No pairing offer was created and no credential was sent.',
    );
  }
  return { apiBase, snapshot, request };
}

async function resolveEnvironmentOfferPublication(
  invocation: EnvironmentOfferInvocation,
  host: VerifiedLocalOfferHost,
  dependencies: EnvironmentCommandDependencies,
): Promise<TailscaleOfferEndpoint | undefined> {
  if (!invocation.tailscale) return undefined;
  return resolveTailscaleOfferEndpoint({
    localApiBase: host.apiBase,
    environmentId: host.snapshot.environmentId,
    servePort: invocation.tailscaleServePort,
    dependencies: dependencies.offer?.tailscale,
  });
}

async function mintEnvironmentPairingOffer(
  host: VerifiedLocalOfferHost,
  publication: TailscaleOfferEndpoint | undefined,
  advertiseUrl: string | undefined,
  scope: string | undefined,
  preapproved: boolean,
): Promise<DevicePairingOffer> {
  try {
    if (publication) {
      try {
        // Check the verified local host's Origin gate without consuming an offer
        // or sending the operator credential through the published endpoint.
        await host.request(host.apiBase, '/.well-known/station/v1', {
          headers: { Origin: new URL(publication.endpoint).origin },
        });
      } catch (error) {
        if (
          error instanceof Error &&
          'code' in error &&
          error.code === 'origin_forbidden'
        ) {
          const origin = new URL(publication.endpoint).origin;
          // Station admits its own Serve address by itself when that address
          // serves only this Station and Funnel is off; anything else is an
          // address the operator has to allow.
          throw new Error(
            `Station does not accept ${origin} as its own address. Add ${origin} under Station › Devices with access › Allowed addresses, then rerun the offer. Station accepts a Tailscale Serve address on its own only when it serves nothing but this Station and Funnel is off.`,
          );
        }
        throw error;
      }
    }
    return parseDevicePairingOffer(
      await host.request(host.apiBase, '/api/pairing/offers', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${host.snapshot.credential}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          endpoint: advertiseUrl ?? publication?.endpoint ?? host.apiBase,
          ...(scope ? { scope } : {}),
          ...(preapproved ? { approval: 'on-create' } : {}),
        }),
      }),
    );
  } catch (error) {
    if (publication?.configured) {
      throw new Error(
        `Pairing offer creation failed after Tailscale HTTPS Serve was configured. To undo this mapping, run \`tailscale serve --https=${new URL(publication.endpoint).port || '443'} off\`. ${(error as Error).message}`,
      );
    }
    throw error;
  }
}

function formatEnvironmentOfferOutput(input: {
  offer: DevicePairingOffer;
  payload: string;
  qr: string;
  publication?: TailscaleOfferEndpoint;
  pairingLink: string;
  browserLink?: string;
}): string {
  const endpoint = new URL(input.offer.endpoint).origin;
  const expires = new Date(input.offer.expiresAt).toISOString();
  return [
    'Station device pairing offer',
    `Endpoint: ${endpoint}`,
    `Pairing code: ${input.offer.manualCode}`,
    `Expires: ${expires}`,
    `Access: ${input.offer.scope}`,
    ...(input.publication?.note ? [input.publication.note] : []),
    input.publication
      ? `Reachability: published privately on this tailnet as ${input.publication.endpoint}.`
      : isLoopbackApiBase(endpoint)
        ? 'Reachability: this offer uses loopback, so a phone cannot reach it directly. Rerun with --tailscale to publish this Station privately on your tailnet, or with --advertise-url=<url> to name an address the phone can already reach.'
        : 'Reachability: verify this advertised endpoint from the joining device; publication and Origin admission are managed separately.',
    'Payload (one-time pairing offer; scan or paste into Join):',
    input.payload,
    ...(input.browserLink ? ['Open in a browser:', input.browserLink] : []),
    'Open in selected Station client:',
    input.pairingLink,
    'If the operating system has no app for that custom scheme:',
    `  ${PAIRING_LINK_REMEDY}`,
    'Terminal QR:',
    input.qr,
    ...(input.publication
      ? [
          'Tailscale teardown (manual only; the offer expiry does not change Serve):',
          `  tailscale serve --https=${new URL(input.publication.endpoint).port || '443'} off`,
        ]
      : []),
  ].join('\n');
}

async function askWhosePhone(
  dependencies: EnvironmentCommandDependencies,
  login?: string,
): Promise<boolean> {
  const who = login ? terminalSafeText(login) : undefined;
  const hint =
    'Choose --my-device for yours or --bind-person for somebody else’s.';
  if (!dependencies.isInteractive)
    throw new Error((who ? `Asking as ${who}. ` : '') + hint);
  const context = who
    ? `Asking as ${who}. Your answer applies to everything under this sign-in. Choose mine only if ${who} is your own. Everything under it will act as you, the Station owner, and can run commands on this computer.`
    : 'Only your own device can connect in advance. Other sign-ins wait for approval.';
  const answer = (
    await (dependencies.readNumber ?? readTerminalAnswer)(
      `${context}\nIs this phone yours, or somebody else’s? Type mine or theirs (Enter to cancel): `,
    )
  )
    .trim()
    .toLowerCase();
  if (answer === 'mine') return true;
  if (answer === 'theirs') return false;
  throw new Error(`Cancelled. Nothing was changed. ${hint}`);
}

/**
 * Host-side pairing offer orchestrator. Discovery/proof, optional publication,
 * credential-bearing mint, and presentation remain separate phases so tests
 * can pin both their behavior and their security ordering.
 */
async function runEnvironmentOfferCommand(
  args: string[],
  dependencies: EnvironmentCommandDependencies,
): Promise<boolean> {
  const invocation = parseEnvironmentOfferInvocation(args);
  if (!invocation) return false;
  const preapproved =
    !invocation.payloadOnly &&
    !invocation.requireApproval &&
    (invocation.myDevice ?? (await askWhosePhone(dependencies)));
  const host = await verifyLocalOfferHost(dependencies);
  const publication = await resolveEnvironmentOfferPublication(
    invocation,
    host,
    dependencies,
  );
  const offer = await mintEnvironmentPairingOffer(
    host,
    publication,
    invocation.advertiseUrl,
    // A QR or link is for a person's device: the Paired devices panel's grant,
    // never `access:manage`. `--payload-only` is the desktop SSH launcher's
    // machine flow, which keeps the Station's default grant.
    invocation.payloadOnly
      ? undefined
      : (invocation.scope ??
          pairingScopePresetString(DEFAULT_PAIRING_SCOPE_PRESET)),
    preapproved,
  );
  const payload = encodeDevicePairingPayload(offer);
  if (invocation.payloadOnly) {
    (dependencies.stdout ?? console.log)(payload);
    return true;
  }
  const renderQr = dependencies.offer?.renderQr ?? renderTerminalQr;
  const qr = await renderQr(payload);
  const pairingLink = encodePairingDeepLink({
    payload,
    clientChannel: invocation.clientChannel,
  });
  (dependencies.stdout ?? console.log)(
    formatEnvironmentOfferOutput({
      offer,
      payload,
      qr,
      publication,
      pairingLink,
      ...(invocation.browserUrl
        ? {
            browserLink: encodeBrowserPairingLink({
              payload,
              browserUrl: invocation.browserUrl,
            }),
          }
        : {}),
    }),
  );
  return true;
}

/**
 * station#1123 slice 2 review fix (MEDIUM, PR #1178): `resolveTarget`
 * (`station-control-delegation.ts`) tries SSH first and only ever falls
 * back to the peer-credential store's own `'peer'`-kind resolution (a
 * different apiBase, a different connection) when NO SSH profile matches
 * the environmentId. This is a loud, non-blocking warning rather than a
 * hard refusal — SSH-then-peer precedence is a disclosed, deliberate
 * ordering (see `resolveTarget`'s own comment), and slice 8 is where that
 * ordering itself may change; provisioning ahead of that landing is
 * legitimate. Best-effort: skipped (never throws) when no SSH-store
 * factory is injected, or when the SSH-side lookup itself fails.
 *
 * station#1123 slice 3 update: the credential provisioned here is no
 * longer unenforced in this case. The SSH target resolution (since #2377
 * C2b, the runtime's `RemoteStationForwarder`) also reads this same store
 * entry in-process and attaches its `Authorization: Bearer` header to
 * requests over the SSH tunnel, so its scope IS what governs access there
 * (the credential requirement in `runtime-http.ts` is what makes that
 * enforceable). SSH precedence now means only "connection routing (the
 * apiBase/tunnel) comes from the SSH profile, not from this credential's
 * own `apiBase` field" — narrower than "not enforced at all", so the
 * message below is retargeted rather than removed.
 */
async function warnIfSshProfileTakesPrecedence(
  environmentId: string,
  dependencies: EnvironmentCommandDependencies,
  stderr: (value: string) => void,
): Promise<void> {
  if (!dependencies.createSshEnvironmentProfileStore) return;
  try {
    const sshStore = dependencies.createSshEnvironmentProfileStore(
      dependencies.projectHome,
    );
    await sshStore.initialize();
    const hasSshProfile = sshStore
      .list()
      .some((profile) => profile.environmentId === environmentId);
    if (hasSshProfile) {
      stderr(
        `Warning: environment '${environmentId}' already has a saved SSH profile. ` +
          "delegate_task connects via the SSH tunnel, not this credential's apiBase " +
          '— but the credential IS attached to and scope-enforced on that SSH-tunneled ' +
          'connection (station#1123 slice 3). Only the apiBase you set here is ignored ' +
          'while the SSH profile exists.',
      );
    }
  } catch {
    // Best-effort advisory only — never block provisioning on this check.
  }
}

/**
 * station#1123 slice 2: local operator-only peer-credential provisioning —
 * the same `EnvironmentSecurityServiceFactory` injection pattern `show`/
 * `credential rotate`/`reset` already use above, operating directly against
 * the server's home-directory JSON store (`PeerCredentialStore`). No new
 * HTTP route or `ConfigureRuntimeRoutesContext` wiring, and it works with
 * the server stopped, matching those existing local admin commands. Slice
 * 4's mutual pairing exchange protocol supersedes this manual path
 * entirely — do not build on top of it.
 */
async function runPeerCredentialCommand(
  args: string[],
  dependencies: EnvironmentCommandDependencies,
): Promise<boolean> {
  const parsed = parseCoreArgs(normalizeEnvironmentArgsForParsing(args));
  if (parsed.positionals[0] !== 'peers') return false;
  const action = parsed.positionals[1];
  if (!['list', 'add', 'remove'].includes(action ?? '')) {
    throw usageError();
  }
  if (!dependencies.createPeerCredentialStore) {
    throw new Error(
      'Peer credential commands require the Station repository launcher (./station).',
    );
  }
  const store = dependencies.createPeerCredentialStore(
    dependencies.projectHome,
  );
  const stdout = dependencies.stdout ?? console.log;
  const stderr = dependencies.stderr ?? console.error;

  if (action === 'list') {
    if (
      parsed.positionals.length !== 2 ||
      Object.keys(parsed.flags).length > 0
    ) {
      throw usageError();
    }
    stdout(JSON.stringify({ peers: store.list() }));
    return true;
  }

  if (action === 'add') {
    if (
      parsed.positionals.length !== 2 ||
      !allowedFlags(parsed.flags, [
        'environment-id',
        'api-base',
        'credential',
        'scope',
        'label',
      ])
    ) {
      throw usageError();
    }
    const environmentId = requireValueFlag(parsed.flags, 'environment-id');
    const peer = {
      environmentId,
      apiBase: requireValueFlag(parsed.flags, 'api-base'),
      credential: requireValueFlag(parsed.flags, 'credential'),
      scope: requireValueFlag(parsed.flags, 'scope'),
      ...(typeof parsed.flags.label === 'string'
        ? { label: parsed.flags.label }
        : {}),
    };
    // Keep restore from moving the home between initialization and the write.
    const lease = acquireStationHomeRuntimeLease(dependencies.projectHome);
    try {
      ensureStationHomeSchemaSync(dependencies.projectHome);
      await warnIfSshProfileTakesPrecedence(
        environmentId,
        dependencies,
        stderr,
      );
      stdout(JSON.stringify(await store.upsert(peer)));
    } finally {
      lease.release();
    }
    return true;
  }

  // action === 'remove'
  if (parsed.positionals.length !== 3 || Object.keys(parsed.flags).length > 0) {
    throw usageError();
  }
  const removed = await store.remove(parsed.positionals[2]);
  stdout(JSON.stringify({ removed }));
  return true;
}

interface PairingRequestView {
  deviceOwner?: 'ask' | 'person' | 'operator' | 'operator-required';
  ownDeviceActsAsOwner?: true;
  requestId: string;
  // Optional: older Station builds and existing test fixtures may omit it.
  // When present it lets `access approve`/`access deny` accept either id
  // that `access list` prints.
  offerId?: string;
  deviceName: string;
  kind?: 'device' | 'delegation';
  /** What the device asked for (or its offer carried), when readable. */
  scope?: string;
  source: 'same-origin' | 'pairing-code' | 'tailnet';
  requester?: {
    provider: 'tailscale-serve';
    login: string;
    displayName?: string;
  };
  requireAccountBinding?: true;
  accountCandidate?: {
    issuer: string;
    subject: string;
    displayName: string;
  };
  createdAt: number;
  expiresAt: number;
  status: 'pending' | 'confirmed' | 'denied';
}

async function requestBareJson<T>(
  apiBase: string,
  path: string,
  init?: RequestInit,
  fetcher: typeof fetch = fetch,
): Promise<T> {
  const response = await fetcher(
    `${apiBase}${path}`,
    withRequestTimeout({ ...init, redirect: 'error' }),
  );
  let value: unknown;
  try {
    value = await readBoundedJson(response);
  } catch {
    throw new Error(
      response.ok
        ? 'Station returned a malformed JSON response.'
        : `Station request failed with HTTP ${response.status}.`,
    );
  }
  if (!response.ok) {
    // The bare pairing routes answer `{ error: <code> }`; keep the code and
    // status on the error (#1796) so a caller branches on them, not on text.
    const error =
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as { error?: unknown }).error
        : undefined;
    const nested =
      typeof error === 'string'
        ? error
        : error && typeof error === 'object' && !Array.isArray(error)
          ? (error as { code?: unknown }).code
          : undefined;
    // A Feature Preview refusal carries its message in `error` and its code
    // beside it (`{ error: <message>, code: 'feature_preview_disabled' }`).
    const topLevel =
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as { code?: unknown }).code
        : undefined;
    const code =
      typeof nested === 'string' && /^[a-z_]{1,64}$/.test(nested)
        ? nested
        : topLevel;
    throw Object.assign(
      new Error(describeBareJsonFailure(response.status, value)),
      {
        status: response.status,
        ...(typeof code === 'string' && /^[a-z_]{1,64}$/.test(code)
          ? { code }
          : {}),
      },
    );
  }
  return value as T;
}

/**
 * The local pairing routes intentionally use bare JSON rather than the
 * product's usual `{ success, data }` envelope. Preserve their explicit
 * server-side error when it is available: an operator approving a phone from
 * the host must be able to distinguish a rejected request from a server fault
 * without reproducing the command through curl. Keep arbitrary response data
 * out of the terminal; only the bounded string error is actionable here.
 */
function describeBareJsonFailure(status: number, value: unknown): string {
  const error =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as { error?: unknown }).error
      : undefined;
  if (typeof error !== 'string' || error.trim().length === 0) {
    return `Station request failed with HTTP ${status}.`;
  }
  // `terminalSafeText` prevents a compromised/failed peer from writing
  // control or bidi characters into the approving host's terminal. Bound the
  // diagnostic too: the response reader caps bytes, but an all-text payload
  // would otherwise still consume an unhelpful amount of terminal output.
  return `Station request failed with HTTP ${status}: ${terminalSafeText(error).slice(0, 512)}`;
}

async function readBoundedJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing response body');
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 64 * 1024) {
      await reader.cancel();
      throw new Error('Response body too large');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
}

/**
 * station#4515 review M2: a handshake's `environmentId` comes from whatever
 * process answered on the resolved loopback port — attacker-controlled, not
 * a value this process minted. It gets interpolated into error text a
 * terminal renders, so it needs the same control/bidi stripping
 * `terminalSafeText` already applies to other untrusted strings this file
 * prints (device names, pairing error bodies), plus a length bound like
 * `describeBareJsonFailure`'s error-text cap — a hostile listener can return
 * an arbitrarily long string.
 */
function sanitizeUntrustedEnvironmentId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) return '(missing)';
  return terminalSafeText(value).slice(0, 128);
}

function parsePairingRequest(value: unknown): PairingRequestView {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Station returned an invalid device access request.');
  }
  const request = value as Partial<PairingRequestView>;
  if (
    typeof request.requestId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(request.requestId) ||
    (request.offerId !== undefined &&
      (typeof request.offerId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(request.offerId))) ||
    typeof request.deviceName !== 'string' ||
    request.deviceName.length === 0 ||
    request.deviceName.length > 64 ||
    !['same-origin', 'pairing-code', 'tailnet'].includes(
      request.source ?? '',
    ) ||
    !Number.isFinite(request.createdAt) ||
    !Number.isFinite(request.expiresAt) ||
    !['pending', 'confirmed', 'denied'].includes(request.status ?? '')
  ) {
    throw new Error('Station returned an invalid device access request.');
  }
  if (
    request.source === 'tailnet' &&
    (request.requester?.provider !== 'tailscale-serve' ||
      typeof request.requester.login !== 'string' ||
      request.requester.login.length === 0 ||
      request.requester.login.length > 254 ||
      (request.requester.displayName !== undefined &&
        (typeof request.requester.displayName !== 'string' ||
          request.requester.displayName.length === 0 ||
          request.requester.displayName.length > 128)))
  ) {
    throw new Error('Station returned an invalid device access request.');
  }
  if (request.source !== 'tailnet' && request.requester !== undefined) {
    throw new Error('Station returned an invalid device access request.');
  }
  if (request.accountCandidate !== undefined) {
    const candidate = request.accountCandidate as unknown;
    if (
      !candidate ||
      typeof candidate !== 'object' ||
      Array.isArray(candidate) ||
      typeof (candidate as { issuer?: unknown }).issuer !== 'string' ||
      (candidate as { issuer: string }).issuer.length === 0 ||
      (candidate as { issuer: string }).issuer.length > 512 ||
      typeof (candidate as { subject?: unknown }).subject !== 'string' ||
      (candidate as { subject: string }).subject.length === 0 ||
      (candidate as { subject: string }).subject.length > 512 ||
      typeof (candidate as { displayName?: unknown }).displayName !==
        'string' ||
      (candidate as { displayName: string }).displayName.length === 0 ||
      (candidate as { displayName: string }).displayName.length > 128
    ) {
      throw new Error('Station returned an invalid device access request.');
    }
  }
  // The requested scope is shown and trimmed, never trusted as authority;
  // an unreadable one is simply not shown.
  const scope =
    typeof request.scope === 'string' && parsePairingScope(request.scope)
      ? request.scope
      : undefined;
  return { ...(request as PairingRequestView), scope };
}

function parsePairingRequestList(value: unknown): PairingRequestView[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Station returned an invalid device access request list.');
  }
  const requests = (value as { requests?: unknown }).requests;
  if (!Array.isArray(requests) || requests.length > 128) {
    throw new Error('Station returned an invalid device access request list.');
  }
  return requests.map(parsePairingRequest);
}

function verifyLocalStationProof(
  snapshot: EnvironmentSecuritySnapshot,
  nonce: string,
  value: unknown,
): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proof = value as Record<string, unknown>;
  if (
    proof.protocolVersion !== STATION_PROOF_PROTOCOL_VERSION ||
    proof.environmentId !== snapshot.environmentId ||
    proof.nonce !== nonce ||
    typeof proof.signature !== 'string' ||
    !/^[A-Za-z0-9_-]{43}$/.test(proof.signature)
  ) {
    return false;
  }
  const expected = createHmac(
    'sha256',
    Buffer.from(snapshot.credential, 'base64url'),
  )
    .update(buildStationProofMessage(snapshot.environmentId, nonce))
    .digest();
  const received = Buffer.from(proof.signature, 'base64url');
  return (
    received.byteLength === expected.byteLength &&
    timingSafeEqual(received, expected)
  );
}

function isLoopbackApiBase(apiBase: string): boolean {
  try {
    const url = new URL(apiBase);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      (url.hostname === '127.0.0.1' || url.hostname === '[::1]') &&
      url.username === '' &&
      url.password === ''
    );
  } catch {
    return false;
  }
}

/**
 * Human phrase for where a resolved target came from. `ResolvedApiBase
 * .source`/`printResolvedTarget` print the raw `ApiBaseSource` enum value
 * verbatim (e.g. `source=station-flag`) for diagnostics; this is an
 * independent, prose vocabulary for the error/confirmation text below, not a
 * mirror of that one.
 */
const API_BASE_SOURCE_LABEL: Record<ApiBaseSource, string> = {
  'api-base-flag': '--api-base',
  'station-flag': '--station',
  'station-env': 'STATION_TARGET',
  'project-station': 'project Station selection',
  'default-station': 'default Station',
  'active-local': 'active local Station',
  loopback: 'loopback fallback',
};

/**
 * station#4515 review M6: names what an approve/deny actually acted on — a
 * default-profile approve previously said only "device access for X?", never
 * naming the Station a script's `station stations use` or project selection
 * silently pointed it at.
 */
function describeResolvedTargetForHuman(resolved: ResolvedApiBase): string {
  // `API_BASE_SOURCE_LABEL` is typed as `Record<ApiBaseSource, string>`, so
  // every source this function can see is exhaustively covered at compile
  // time — no runtime fallback is reachable.
  const sourceLabel = API_BASE_SOURCE_LABEL[resolved.source];
  return resolved.station
    ? `Station "${resolved.station}" (${sourceLabel})`
    : `${resolved.apiBase} (${sourceLabel})`;
}

/**
 * station#4515 review L9: the direct-invocation remedy printed in an error
 * must not bake in `--force` as if scripted use were the only option — an
 * interactive shell gets a confirmation prompt instead. `list` needs neither
 * a request id nor a force guard at all.
 */
function suggestDirectAccessInvocation(
  action: string,
  apiBase: string,
): string {
  if (action === 'people')
    return `station environment people --api-base=${apiBase}`;
  const base = `station environment access ${action} --api-base=${apiBase}`;
  if (action === 'list') return `${base}.`;
  if (action === 'approve')
    return `${base} <request-id>. It asks for the number the device shows.`;
  if (action === 'revoke' || action === 'remove')
    return `${base} <device>. Interactively this prompts for confirmation; pass --force only for non-interactive/scripted use.`;
  return (
    `${base} <request-id>. Interactively this prompts for confirmation; ` +
    'pass --force only for non-interactive/scripted use.'
  );
}

/**
 * The scope `--scope` keeps of a request: its tokens, each one the device
 * asked for, in the vocabulary's order. Refused for an account binding, which
 * confirms the request as asked, and for a request whose scope this Station
 * did not report.
 */
function approvalKeptScope(
  request: PairingRequestView,
  flag: string | boolean,
  bindAccount: boolean,
): string {
  if (typeof flag !== 'string')
    throw new Error(
      '--scope needs the scopes to keep, e.g. --scope=orchestration:read',
    );
  if (bindAccount)
    throw new Error('--scope cannot be combined with --bind-account.');
  const requested = request.scope ? parsePairingScope(request.scope) : null;
  if (!requested)
    throw new Error(
      'This Station did not report what the request asks for, so --scope cannot narrow it. Update the Station, or approve without --scope.',
    );
  const tokens = flag
    .split(',')
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
  if (tokens.length === 0)
    throw new Error('--scope needs at least one scope to keep.');
  for (const token of tokens)
    if (!(requested as readonly string[]).includes(token))
      throw new Error(
        `${JSON.stringify(terminalSafeText(token).slice(0, 64))} is not something this request asks for. It asks for: ${requested.join(', ')}.`,
      );
  return PAIRING_SCOPES.filter((token: PairingScope) =>
    tokens.includes(token),
  ).join(' ');
}

function accessRequestLabel(request: PairingRequestView): string {
  const identity =
    request.source === 'tailnet' && request.requester
      ? `, verified Tailscale user ${JSON.stringify(
          terminalSafeText(
            request.requester.displayName ?? request.requester.login,
          ),
        )}`
      : '';
  return `${JSON.stringify(terminalSafeText(request.deviceName))} (${request.source}${identity})`;
}

/**
 * Formats a pairing request for `access list` output. Leads with the device
 * name and the requesting user's identity (when known) so an operator never
 * has to cross-reference an id to tell requests apart, then trails with the
 * ids and timing metadata needed to act on the request.
 */
function pairingRequestListEntry(
  request: PairingRequestView,
): Record<string, unknown> {
  const requestedBy =
    request.source === 'tailnet' && request.requester
      ? (request.requester.displayName ?? request.requester.login)
      : undefined;
  return {
    deviceName: request.deviceName,
    ...(requestedBy !== undefined ? { requestedBy } : {}),
    ...(request.scope !== undefined
      ? { asksFor: parsePairingScope(request.scope) }
      : {}),
    ...(request.accountCandidate
      ? { accountCandidate: request.accountCandidate }
      : {}),
    status: request.status,
    source: request.source,
    requestId: request.requestId,
    ...(request.offerId !== undefined ? { offerId: request.offerId } : {}),
    createdAt: request.createdAt,
    expiresAt: request.expiresAt,
  };
}

function allowedFlags(
  flags: Record<string, string | boolean>,
  names: readonly string[],
): boolean {
  return Object.keys(flags).every((name) => names.includes(name));
}

function pairingErrorSignal(error: unknown): {
  code?: string;
  status?: number;
} {
  if (error && typeof error === 'object') {
    const record = error as { code?: unknown; status?: unknown };
    return {
      code: typeof record.code === 'string' ? record.code : undefined,
      status: typeof record.status === 'number' ? record.status : undefined,
    };
  }
  return {};
}

/** The longest the back-off grows to when a host gives no Retry-After. */
const PAIRING_BACKOFF_CEILING_MS = 30_000;

/**
 * How long to wait after a "slow down" answer. The host's own Retry-After wins
 * (carried as `retryAfterMs`, or `retryAfterSeconds`, on the error); when it
 * sent none, back off from the poll interval, doubling per consecutive answer.
 */
function rateLimitWaitMs(
  error: unknown,
  consecutive: number,
  intervalMs: number,
): number {
  const hint = error as {
    retryAfterMs?: unknown;
    retryAfterSeconds?: unknown;
  } | null;
  if (typeof hint?.retryAfterMs === 'number' && hint.retryAfterMs > 0)
    return hint.retryAfterMs;
  if (typeof hint?.retryAfterSeconds === 'number' && hint.retryAfterSeconds > 0)
    return hint.retryAfterSeconds * 1000;
  return Math.min(
    intervalMs * 2 ** (consecutive + 1),
    PAIRING_BACKOFF_CEILING_MS,
  );
}

/**
 * The host-local selector to print beside an approve command. Approving runs
 * on the Station's own host, where a saved default Station could otherwise
 * decide which Station answers, so the command names its target. A loopback
 * origin is already the address the host uses. Any other origin this CLI will
 * pair with is https, whose port is a proxy's (a Tailscale serve port, say),
 * not the one the Station listens on, and the host does not advertise that:
 * there is no command to print, so this returns null and the caller points to
 * the approval in Station on the host instead.
 */
function hostLocalSelector(origin: string): string | null {
  return isLoopbackApiBase(origin)
    ? `--api-base=${new URL(origin).origin}`
    : null;
}

function defaultDeviceName(resolveHostname: () => string): string {
  const base = `${resolveHostname()} CLI`.trim() || 'Station CLI';
  return Array.from(base).slice(0, 64).join('');
}

export interface PairSavedStationInput {
  readOnly?: boolean;
  endpoint: string;
  name?: string;
  deviceName?: string;
  timeoutSeconds?: number;
  /** Re-pair an already credentialed binding. */
  force?: boolean;
  /** Setup's deliberate default-selection boundary. */
  makeDefault?: boolean;
  setupSource?: StationProfileSetupSource;
  /** `stations edit` or an explicit --force authorized a target replacement. */
  allowEndpointReplacement?: boolean;
}

export interface PairSavedStationDependencies
  extends AccessRequestDependencies {
  onMatchNumber?: (number: string) => void;
  stdout?: (value: string) => void;
}

export interface PairSavedStationResult {
  profile: ReturnType<typeof registerPairedProfile>['profile'];
  alreadyPaired: boolean;
}

/**
 * The sole requester-side pairing transaction. It deliberately leaves the
 * current named binding alone until the host approves, the new immutable
 * keyring entry is durable, and one metadata commit succeeds.
 */
export async function pairSavedStation(
  input: PairSavedStationInput,
  dependencies: PairSavedStationDependencies = {},
): Promise<PairSavedStationResult> {
  const stdout = dependencies.stdout ?? console.log;
  const requestAccess =
    dependencies.requestAccess ?? requestCurrentStationAccess;
  const exchange = dependencies.exchangePairing ?? exchangeDevicePairing;
  const credentialStore =
    dependencies.credentialStore ?? getProfileCredentialStore();
  const sleep =
    dependencies.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = dependencies.now ?? Date.now;
  const resolveHostname = dependencies.hostname ?? hostname;
  const registerProfile = dependencies.registerProfile ?? registerPairedProfile;
  const createCredentialRef =
    dependencies.createCredentialRef ?? newPairingCredentialRef;
  const origin = normalizeProfileEndpoint(input.endpoint);
  assertCredentialTransportAllowed(origin);

  if (input.name !== undefined) assertValidProfileName(input.name);
  const deviceName = input.deviceName ?? defaultDeviceName(resolveHostname);
  if (deviceName.trim().length === 0 || deviceName.length > 64) {
    throw new Error('--device-name must be 1-64 characters.');
  }
  const timeoutSeconds =
    input.timeoutSeconds ?? DEFAULT_PAIRING_TIMEOUT_SECONDS;
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds <= 0) {
    throw new Error('--timeout must be a positive whole number of seconds.');
  }
  const initialStore = readProfileStore();
  const initialProfile = input.name
    ? initialStore.profiles.find(
        (profile) => profile.name.toLowerCase() === input.name!.toLowerCase(),
      )
    : initialStore.profiles.find((profile) => profile.endpoint === origin);
  if (
    initialProfile &&
    initialProfile.endpoint !== origin &&
    !input.force &&
    !input.allowEndpointReplacement
  ) {
    throw new Error(
      `Station "${initialProfile.name}" points at ${initialProfile.endpoint}; refusing to replace its credential binding with ${origin}. Use station stations edit ${initialProfile.name} ${origin} --pair, or rerun with --force.`,
    );
  }
  // Snapshot the exact named binding before the approval wait. Registration
  // compares it under the profile-store CAS, so a stale approval cannot erase
  // a newer edit, forget, or credential refresh.
  const name = input.name ?? initialProfile?.name ?? suggestProfileName(origin);
  const existingRef =
    initialProfile?.endpoint === origin
      ? initialProfile.credentialRef
      : undefined;
  // A CLI host enrollment is never read outside its pinned transport, so
  // only its presence is checked here (#6019).
  const existingCredential = existingRef
    ? isCliHostCredentialRef(existingRef)
      ? credentialStore.status(existingRef) === 'available'
      : credentialStore.get(existingRef)
    : undefined;
  if (input.readOnly && initialProfile)
    throw new Error('Read-only pairing requires a new Station name.');
  if (existingCredential && !input.force) {
    const profile = input.makeDefault
      ? selectPairedProfileAsDefault(
          initialProfile!,
          initialStore.defaultProfile,
        )
      : initialProfile!;
    stdout(
      `Already paired with ${origin} as Station "${profile.name}". Re-pair with --force.`,
    );
    return { profile, alreadyPaired: true };
  }

  // Each app needs an independently revocable device even when the client
  // has a saved pairing identity for the same origin.
  const identity = input.readOnly ? { clientInstanceId: randomUUID() } : {};
  let access: Awaited<ReturnType<typeof requestCurrentStationAccess>>;
  try {
    access = await requestAccess({
      endpoint: origin,
      deviceName,
      origin,
      ...identity,
      ...(input.readOnly
        ? { scope: pairingScopePresetString('read-only') }
        : {}),
    });
  } catch (error) {
    const { code } = pairingErrorSignal(error);
    if (code === 'match_number_upgrade_required')
      throw new Error(pairingUpgradeCopy.match_number_upgrade_required);
    if (code === 'match_number_missing')
      throw new Error(
        `${origin} didn’t send a number with this request. Run this again.`,
      );
    if (code === 'update_required')
      throw new Error(pairingUpgradeCopy.update_required);
    throw new Error(
      `Could not request device access from ${origin}: ${describeApiError(
        code ?? (error instanceof Error ? error.message : error),
        'the host rejected the pairing request',
      )}`,
    );
  }
  const { offerId, proof, requestId, matchNumber, expiresAt } = access;
  if (
    typeof offerId !== 'string' ||
    typeof proof !== 'string' ||
    typeof requestId !== 'string'
  ) {
    throw new Error(
      `Unexpected access-request response from ${origin}: missing pending-exchange fields (offerId/proof/requestId).`,
    );
  }
  const selector = hostLocalSelector(origin);
  if (
    typeof matchNumber !== 'string' ||
    !MATCH_NUMBER_PATTERN.test(matchNumber)
  )
    throw new Error(
      `${origin} didn’t send a number with this request. Run this again.`,
    );
  dependencies.onMatchNumber?.(matchNumber);
  const minutes = Math.max(0, Math.ceil((expiresAt - now()) / 60_000));
  const expiry = Number.isFinite(minutes)
    ? ` (expires in ${minutes} minute${minutes === 1 ? '' : 's'})`
    : '';
  stdout(
    [
      `Asked ${origin} for access as ${JSON.stringify(terminalSafeText(access.deviceName ?? deviceName))}.`,
      `Your number: ${formatMatchNumber(matchNumber).visual}`,
      `${pairingApprovalCopy.numberNote} On that Station, open Notifications or`,
      'Station › Devices with access, or run there:',
      // On loopback the command names this Station, so a host with another
      // saved default cannot answer instead; off loopback the port is unknown.
      `  ${knownOperatorCli(access.operatorCli) ?? 'station'} environment access approve ${requestId}${selector ? ` ${selector}` : ''}`,
      'It asks for the number.',
      `Waiting for approval…${expiry}`,
    ].join('\n'),
  );

  const timeoutMs = timeoutSeconds * 1000;
  const intervalMs = PAIRING_POLL_INTERVAL_SECONDS * 1000;
  const started = now();
  let result: Awaited<ReturnType<typeof exchangeDevicePairing>> | undefined;
  // Consecutive "slow down" answers: the back-off grows with each, and a
  // pending answer starts it over.
  let rateLimited = 0;
  const timedOut = () => {
    if (input.readOnly)
      return new Error(
        'Pairing timed out. Run the same read-only pairing command again to request a new number.',
      );
    const retry = input.name
      ? `station stations pair ${input.name}`
      : `station environment access request --api-base=${origin}`;
    return new Error(
      `Timed out after ${timeoutSeconds}s waiting for the host to approve request ${requestId}. ` +
        `Approve it on the host, then rerun: ${retry}.`,
    );
  };
  let asked = false;
  while (result === undefined) {
    // No request goes out once the budget is spent, whatever slept it away.
    if (asked && now() - started >= timeoutMs) throw timedOut();
    asked = true;
    try {
      result = await exchange({
        endpoint: origin,
        offerId,
        proof,
        requestId,
        ...identity,
      });
    } catch (error) {
      const { code, status } = pairingErrorSignal(error);
      if (
        code === 'request_denied' &&
        status === 403 &&
        (error as { reason?: unknown } | null)?.reason === 'match_mismatch'
      ) {
        const copy = pairingStateCopy('mismatch-access-request', origin);
        throw new Error(`${copy.title}. ${copy.message}`);
      }
      if (code === 'rate_limited' || status === 429) {
        // The host asked for fewer checks. That is not a refusal: wait as long
        // as it said (its Retry-After), or back off when it said nothing, but
        // never past the deadline the person set.
        const remainingMs = timeoutMs - (now() - started);
        if (remainingMs <= 0) throw timedOut();
        const waitMs = Math.min(
          rateLimitWaitMs(error, rateLimited, intervalMs),
          remainingMs,
        );
        rateLimited += 1;
        stdout(
          `The host is limiting how often pairing is checked. Checking again in ${Math.ceil(waitMs / 1000)}s.`,
        );
        await sleep(waitMs);
        continue;
      }
      rateLimited = 0;
      if (code === 'request_denied' || status === 403) {
        throw new Error(`${origin} turned this request down (${requestId}).`);
      }
      if (code === 'offer_expired' || status === 410) {
        throw new Error(
          'The pairing offer expired before it was approved. Rerun to start a new request.',
        );
      }
      if (code !== 'request_not_confirmed' && status !== 409) {
        throw new Error(
          `Pairing exchange failed: ${describeApiError(
            code ?? (error instanceof Error ? error.message : error),
            'unexpected pairing error',
          )}`,
        );
      }
      const remaining = timeoutMs - (now() - started);
      if (remaining <= 0) throw timedOut();
      await sleep(Math.min(intervalMs, remaining));
    }
  }
  if (!result.credential) {
    throw new Error(
      'The host completed pairing without issuing a bearer credential.',
    );
  }

  if (
    input.readOnly &&
    (result.device?.scope !== pairingScopePresetString('read-only') ||
      (result.access &&
        result.access.effectiveScope !== pairingScopePresetString('read-only')))
  )
    throw new Error(
      'Station did not confirm read-only access. No credential was saved. Remove the device in Station and check its permissions before pairing again.',
    );
  const credentialRef = createCredentialRef(result.environmentId);
  try {
    credentialStore.set(credentialRef, result.credential);
  } catch (error) {
    try {
      credentialStore.delete(credentialRef);
    } catch (rollbackError) {
      throw new Error(
        `Could not store the new pairing credential (${(error as Error).message}); credential rollback also failed (${(rollbackError as Error).message}).`,
      );
    }
    throw new Error(
      `Could not store the new pairing credential; the existing Station binding was preserved: ${(error as Error).message}`,
    );
  }
  let registration: ReturnType<typeof registerProfile>;
  try {
    await dependencies.beforeRegisterProfile?.();
    registration = registerProfile(origin, {
      name,
      environmentId: result.environmentId,
      credentialRef,
      ...(initialProfile ? { expectedProfile: initialProfile } : {}),
      ...(input.makeDefault
        ? { expectedDefaultProfile: initialStore.defaultProfile }
        : {}),
      makeDefault: input.makeDefault,
      allowEndpointReplacement:
        input.allowEndpointReplacement === true || input.force === true,
      setupSource: input.setupSource,
      now: now(),
    });
  } catch (error) {
    try {
      credentialStore.delete(credentialRef);
    } catch (rollbackError) {
      throw new Error(
        `Saved Station metadata write failed (${(error as Error).message}); credential rollback also failed (${(rollbackError as Error).message}).`,
      );
    }
    throw error;
  }
  const previousRef = registration.previousProfile?.credentialRef;
  let cleanupCompleted = true;
  try {
    if (
      previousRef &&
      previousRef.id !== credentialRef.id &&
      !isCredentialRefReferenced(previousRef)
    ) {
      credentialStore.delete(previousRef);
    }
  } catch {
    // The pairing metadata commit is already durable. Preserve that success
    // and the new keyring ref; a later cleanup failure only retains the old
    // opaque ref until the credential store/profile metadata is healthy.
    cleanupCompleted = false;
  }
  stdout(
    `Paired with ${origin} (environment ${sanitizeUntrustedEnvironmentId(result.environmentId)}). ` +
      `Credential stored in the OS credential store. Saved as Station "${registration.profile.name}".`,
  );
  if (!cleanupCompleted) {
    stdout(
      'The new Station binding is active, but retirement of the replaced credential could not be confirmed.',
    );
  }
  return { profile: registration.profile, alreadyPaired: false };
}

/**
 * Requester-side device pairing: obtains a bearer credential from a remote
 * Station host over its public pairing endpoints, then stores it keyed by
 * host origin so a later `station chat --api-base=<host>` authenticates
 * automatically. This is the mirror of the host-side `access approve`: here
 * the CLI is the device asking to be let in.
 *
 * Approval is detected by attempting the exchange on a bounded interval: the
 * host answers `request_not_confirmed` (HTTP 409) while the operator has not
 * approved yet, `request_denied` (403) if they reject it, and returns the
 * bearer credential once approved. The command polls until approval, denial,
 * offer expiry, or `--timeout` — it never busy-spins.
 */
async function runAccessRequestCommand(
  args: string[],
  dependencies: EnvironmentCommandDependencies,
): Promise<boolean> {
  const normalizedArgs = normalizeEnvironmentArgsForParsing(args);
  const parsed = parseCoreArgs(normalizedArgs);
  if (
    parsed.positionals[0] !== 'access' ||
    environmentAccessRoute(parsed.positionals[1]) !== 'pairing'
  ) {
    return false;
  }
  if (
    parsed.positionals.length !== 2 ||
    !allowedFlags(parsed.flags, ACCESS_REQUEST_FLAGS)
  ) {
    throw usageError();
  }
  const pairingFlags = collectPairingFlags(
    normalizedArgs,
    ACCESS_REQUEST_FLAGS,
  );

  const apiBaseFlag = pairingValueFlag(pairingFlags, 'api-base');
  if (apiBaseFlag === undefined) {
    throw new Error(
      'station environment access request requires --api-base=<host-url> — the remote Station you want to pair with.',
    );
  }
  const stationFlag = pairingValueFlag(pairingFlags, 'station');
  if (stationFlag !== undefined) assertValidProfileName(stationFlag);
  const deviceName = pairingValueFlag(pairingFlags, 'device-name');
  const timeout = pairingValueFlag(pairingFlags, 'timeout');
  const force = pairingBooleanFlag(pairingFlags, 'force');
  // Here `--station` names the saved Station that a successful direct pairing
  // will create; it is not a second target selector beside `--api-base`.
  const apiBase = resolveApiBase({
    ...parsed,
    flags: {
      ...Object.fromEntries(
        Object.entries(parsed.flags).filter(([name]) => name !== 'station'),
      ),
      ...(parsed.flags.verbose === true ? { verbose: true } : {}),
    },
  });
  await pairSavedStation(
    {
      endpoint: apiBase,
      ...(typeof stationFlag === 'string' ? { name: stationFlag } : {}),
      ...(deviceName !== undefined ? { deviceName } : {}),
      ...(timeout !== undefined ? { timeoutSeconds: Number(timeout) } : {}),
      force,
    },
    { ...dependencies.pairing, stdout: dependencies.stdout },
  );
  return true;
}

/** A bare host command prefers the live listener in its own runtime home. */
function resolveLocalOperatorTarget(
  parsed: ReturnType<typeof parseCoreArgs>,
  projectHome: string,
): ResolvedApiBase {
  if (
    parsed.flags['api-base'] !== undefined ||
    parsed.flags.station !== undefined ||
    process.env.STATION_TARGET
  ) {
    return resolveApiBaseDetailed(parsed);
  }
  const activeLocal = readActiveLocalStation({
    path: activeLocalStationPath(projectHome),
  });
  if (activeLocal) {
    const resolved: ResolvedApiBase = {
      apiBase: activeLocal,
      source: 'active-local',
    };
    rememberResolvedApiBase(resolved);
    return resolved;
  }
  return resolveApiBaseDetailed(parsed);
}

/**
 * The operator channel on this Station's own host (#1796: shared by the
 * pairing-request verbs and the device-scope verbs). A loopback listener
 * must prove it owns the Station home this process reads, and only then is
 * the home's operator credential sent. Nothing here is reachable from a
 * paired remote CLI: a non-loopback target is refused before any read.
 */
async function openLocalOperatorChannel(
  parsed: ReturnType<typeof parseCoreArgs>,
  action: string,
  dependencies: EnvironmentCommandDependencies,
): Promise<{
  requestOperatorJson: (path: string, init?: RequestInit) => Promise<unknown>;
  resolved: ReturnType<typeof resolveApiBaseDetailed>;
  apiBase: string;
}> {
  const resolved = resolveLocalOperatorTarget(parsed, dependencies.projectHome);
  const apiBase = resolved.apiBase;
  const targetProfile = resolved.station
    ? findProfile(resolved.station)
    : undefined;
  if (!isLoopbackApiBase(apiBase)) {
    throw new Error(
      targetProfile
        ? `Station "${targetProfile.name}" targets ${apiBase}, which is not a loopback address. ` +
            'Environment-security commands (access list/approve/deny and operator passkeys) operate only on a Station ' +
            "running on this same machine. Run this host-operator command directly on that Station's host, " +
            `or pass a Station saved with a loopback (127.0.0.1 or [::1]) endpoint.`
        : `Operator access commands (access list/approve/deny and operator passkeys) require a loopback --api-base, but this resolved to ${apiBase}. ` +
            'Run this command on the Station host or over SSH, and pass an explicit ' +
            `--api-base=http://127.0.0.1:${DEFAULT_SERVER_PORT} if a remote Station is your default.`,
    );
  }
  // station#4515 review H1: what actually grants trust for a profile-addressed
  // target is `localService.baseDir` — the exact Station home `station setup
  // local` recorded, which lets the security service below read THAT home's
  // own operator credential instead of this process's unrelated default one.
  // A profile with no recorded local service (e.g. paired rather than
  // installed by this CLI) has no such home to read, so refuse up front with
  // an honest reason instead of proceeding to a cryptographic proof that can
  // only fail and, when it fails, would misleadingly blame "the listener"
  // for a problem that is really "this saved Station's home is unknown".
  if (targetProfile && !targetProfile.localService?.baseDir) {
    throw new Error(
      `Station "${targetProfile.name}" has no recorded local home. It was saved by pairing ` +
        '(or `stations add`), not `station setup local`, so this saved Station does not record ' +
        "the home directory environment-security commands need in order to read that Station's " +
        "own operator credential from disk. Set STATION_HOME to that Station's home directory, " +
        `then run: ${suggestDirectAccessInvocation(action, apiBase)}`,
    );
  }
  const request = dependencies.request ?? requestBareJson;
  const serviceProjectHome =
    targetProfile?.localService?.baseDir ?? dependencies.projectHome;
  const snapshot = dependencies.createService
    ? await (async () => {
        const service = requireSecurityService({
          ...dependencies,
          projectHome: serviceProjectHome,
        });
        return targetProfile?.localService?.baseDir
          ? readSavedStationRecord(
              service,
              targetProfile.name,
              targetProfile.localService.baseDir,
            )
          : readOwnRecord(
              { ...dependencies, projectHome: serviceProjectHome },
              resolved.source === 'api-base-flag' ? apiBase : undefined,
            );
      })()
    : readExistingEnvironmentSecurityRecord(serviceProjectHome);
  const handshake = await request(apiBase, '/.well-known/station/v1');
  // station#4515 review NEW-3: an explicit, standalone shape rejection —
  // mirrors the sibling check in `verifyLocalOfferHost` above
  // (`!handshake || typeof handshake !== 'object' || Array.isArray(handshake)`)
  // rather than folding a malformed handshake to `handshakeEnvironmentId =
  // undefined` and relying on it happening to differ from
  // `snapshot.environmentId`. That fold alone would treat a malformed or
  // missing handshake as a MATCH if `snapshot.environmentId` were ever
  // itself empty/undefined — a defensive property this file's error paths
  // should never depend on the security service to uphold.
  const handshakeIsWellFormed =
    Boolean(handshake) &&
    typeof handshake === 'object' &&
    !Array.isArray(handshake);
  const handshakeEnvironmentId = handshakeIsWellFormed
    ? (handshake as { environmentId?: unknown }).environmentId
    : undefined;
  // station#4515 review H1: the ORIGINAL comparison — the loopback listener
  // must match the identity actually read from the resolved home — is
  // unchanged. What changed is which home gets resolved (above): a profile
  // with a recorded `localService.baseDir` resolves to THAT Station's own
  // home rather than this process's default one, so the comparison now
  // succeeds for the Station actually being addressed. `targetProfile
  // .environmentId` (the value pairing recorded) is never itself the trust
  // boundary; it only enriches the error below when it has drifted from
  // what the resolved home currently reports.
  if (
    !handshakeIsWellFormed ||
    handshakeEnvironmentId !== snapshot.environmentId
  ) {
    const advertised = sanitizeUntrustedEnvironmentId(handshakeEnvironmentId);
    if (targetProfile) {
      const staleNote =
        targetProfile.environmentId !== undefined &&
        targetProfile.environmentId !== snapshot.environmentId
          ? ` This saved Station's own pairing record (environment ${targetProfile.environmentId}) ` +
            "is also out of date relative to its home's current environment — most likely its " +
            'identity was reset or re-provisioned since it was paired; re-pair or re-provision ' +
            'this saved Station to refresh it.'
          : '';
      throw new Error(
        `Station "${targetProfile.name}" targets ${apiBase}, but the loopback listener there ` +
          `advertised environment ${advertised}, not the environment (${snapshot.environmentId}) ` +
          `its recorded home currently owns. The loopback listener there is not the Station ` +
          `saved as "${targetProfile.name}".${staleNote} Set STATION_HOME to that Station's ` +
          `home directory, then run: ${suggestDirectAccessInvocation(action, apiBase)}`,
      );
    }
    throw new Error(
      'The loopback Station identity does not match this local Station home. Check STATION_HOME, STATION_PORT, and --api-base.',
    );
  }
  const nonce = randomBytes(32).toString('base64url');
  const proof = await request(apiBase, PUBLIC_STATION_PROOF_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      protocolVersion: STATION_PROOF_PROTOCOL_VERSION,
      nonce,
    }),
  });
  if (!verifyLocalStationProof(snapshot, nonce, proof)) {
    throw new Error(
      targetProfile
        ? `The loopback listener for Station "${targetProfile.name}" (${apiBase}) could not ` +
            'prove it owns this Station environment. No credential was sent.'
        : 'The loopback listener could not prove it owns this Station environment. No credential was sent.',
    );
  }
  const operatorHeaders = {
    Authorization: `Bearer ${snapshot.credential}`,
  };
  const requestOperatorJson = (path: string, init?: RequestInit) =>
    request(apiBase, path, {
      ...init,
      headers: { ...operatorHeaders, ...(init?.headers ?? {}) },
    });

  return { requestOperatorJson, resolved, apiBase };
}

/** Service controls ignore saved and ambient remote targets. Fail closed when the home has no live listener. */
export function localServiceTarget(projectHome: string) {
  const origin = readActiveLocalStation({
    path: activeLocalStationPath(projectHome),
  });
  if (!origin || !isLoopbackApiBase(origin))
    throw new Error(
      'No running local Station found in this home. Check station service status.',
    );
  return `--api-base=${origin}`;
}

export async function serviceOperator(projectHome: string) {
  const { requestOperatorJson } = await openLocalOperatorChannel(
    parseCoreArgs([localServiceTarget(projectHome)]),
    'service',
    { projectHome },
  );
  return requestOperatorJson;
}

export async function pendingServiceRequests(projectHome: string) {
  const request = await serviceOperator(projectHome);
  return parsePairingRequestList(await request('/api/pairing/requests'))
    .filter(
      (item) => item.status === 'pending' && !item.requestId.startsWith('-'),
    )
    .map((item) => ({
      value: item.requestId,
      label: `${accessRequestLabel(item)} · ${terminalSafeText(item.scope ?? 'Device access')}`,
    }));
}

/**
 * `station environment operator passkeys …` (#3257, S2b): the host half of
 * operator passkey enrollment. Same trust as the access verbs: it runs only
 * against a Station on this machine and only after that Station proves it owns
 * this home, then sends the home's operator credential.
 *
 * `approve <code>` takes the code the BROWSER displays. The listing
 * deliberately never prints codes: confirming is comparing, not copying.
 */
const PASSKEY_ERROR_TEXT: Record<string, string> = {
  invalid_code:
    'No pending enrollment request has that code. Check the code shown in the browser; it expires after 5 minutes and works once.',
  rate_limited: 'Too many wrong codes. Wait a few minutes before trying again.',
  enrollment_unavailable:
    'Operator passkey enrollment needs STATION_TRUSTED_CONSENT_ORIGIN (an HTTPS origin on a DNS name) on the Station. A Station reachable only by IP has no remote operator sign-in.',
  passkey_not_found: 'No active operator passkey has that id.',
  store_unavailable:
    'The operator passkey store could not be opened privately, so passkeys are unavailable.',
  device_gone:
    'The device that opened this request is no longer paired. Nothing was confirmed.',
  device_mismatch:
    'The request with that code was not opened by the device you named. Nothing was confirmed; run `station environment operator passkeys` to see who asked.',
  authentication_required:
    "The Station did not accept this home's operator credential.",
};

interface PasskeyRequestDetails {
  deviceLabel?: unknown;
  rpId?: unknown;
  expiresAt?: unknown;
  requester?: {
    kind?: unknown;
    deviceId?: unknown;
    pairedAt?: unknown;
    scope?: unknown;
    active?: unknown;
  };
}

/** The label is the device's own claim; the id, pairing date and scope are Station's. */
function describePasskeyRequest(request: PasskeyRequestDetails): string {
  const who = request.requester ?? {};
  const paired =
    typeof who.pairedAt === 'number'
      ? new Date(who.pairedAt).toISOString()
      : 'n/a';
  return [
    `Device name (chosen by the device): ${terminalSafeText(String(request.deviceLabel))}`,
    `Device id: ${terminalSafeText(String(who.deviceId ?? 'unknown'))} (${who.kind === 'operator-credential' ? 'the operator credential' : 'paired device'})`,
    `Paired: ${paired}${who.active === false ? ' (NO LONGER PAIRED)' : ''}`,
    `Scopes: ${terminalSafeText(String(who.scope || 'n/a'))}`,
    `For: ${terminalSafeText(String(request.rpId))}, expires ${new Date(Number(request.expiresAt)).toISOString()}`,
  ].join('\n');
}

function passkeyCommandFailure(error: unknown): Error {
  const code = (error as { code?: unknown }).code;
  const text = typeof code === 'string' ? PASSKEY_ERROR_TEXT[code] : undefined;
  return text ? new Error(text) : (error as Error);
}

async function runOperatorPasskeysCommand(
  args: string[],
  dependencies: EnvironmentCommandDependencies,
): Promise<boolean> {
  const parsed = parseCoreArgs(normalizeEnvironmentArgsForParsing(args));
  if (parsed.positionals[0] !== 'operator') return false;
  if (parsed.positionals[1] !== 'passkeys') throw usageError();
  const action = parsed.positionals[2] ?? 'list';
  if (!['list', 'approve', 'deny', 'revoke'].includes(action)) {
    throw usageError();
  }
  const json = parsed.flags.json === true;
  if (
    !allowedFlags(parsed.flags, [
      'api-base',
      'station',
      ...(action === 'list' ? ['json'] : []),
      ...(action === 'approve' ? ['device'] : []),
    ]) ||
    (parsed.flags.json !== undefined && parsed.flags.json !== true)
  ) {
    throw usageError();
  }
  // The browser shows the code as "482 913"; accept it split or joined.
  const operand = parsed.positionals.slice(3).join('');
  if (action === 'list' && operand !== '') throw usageError();
  if (
    (action === 'approve' || action === 'deny') &&
    !/^[0-9]{6}$/.test(operand)
  ) {
    throw new Error(
      `Usage: station environment operator passkeys ${action} <6-digit code shown in the browser>`,
    );
  }
  if (action === 'revoke' && !/^[A-Za-z0-9_-]{1,32}$/.test(operand)) {
    throw new Error(
      'Usage: station environment operator passkeys revoke <passkey-id> (see `station environment operator passkeys`)',
    );
  }
  const { requestOperatorJson } = await openLocalOperatorChannel(
    parsed,
    'passkeys',
    dependencies,
  );
  const write = dependencies.stdout ?? console.log;
  const base = '/api/pairing/operator-passkeys';
  try {
    if (action === 'approve' || action === 'deny') {
      let device: string | undefined;
      if (action === 'approve') {
        device =
          typeof parsed.flags.device === 'string'
            ? parsed.flags.device
            : undefined;
        if (parsed.flags.device !== undefined && device === undefined) {
          throw new Error('--device needs a device id prefix.');
        }
        if (device === undefined) {
          // Show who asked, then require a human to commit.
          if (!dependencies.isInteractive || !dependencies.confirm) {
            throw new Error(
              'Approving needs to know WHICH device asked. Run `station environment operator passkeys` to see the requests, then pass --device <id-prefix> of the device you expect (or run this on a terminal and confirm).',
            );
          }
          const details = (await requestOperatorJson(
            `${base}/requests/inspect`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ code: operand }),
            },
          )) as PasskeyRequestDetails;
          write(describePasskeyRequest(details));
          if (
            !(await dependencies.confirm(
              'Enroll an operator passkey for this device?',
            ))
          ) {
            write('Cancelled. Nothing was confirmed.');
            return true;
          }
          device = String(details.requester?.deviceId ?? '');
        }
      }
      const result = (await requestOperatorJson(`${base}/requests/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: operand,
          ...(device !== undefined ? { device } : {}),
        }),
      })) as { deviceLabel?: unknown; rpId?: unknown };
      const label = terminalSafeText(
        String(result.deviceLabel ?? 'the browser'),
      );
      write(
        action === 'approve'
          ? `Confirmed. Finish creating the passkey in ${label}.`
          : `Denied the enrollment request from ${label}.`,
      );
      return true;
    }
    if (action === 'revoke') {
      const result = (await requestOperatorJson(
        `${base}/${encodeURIComponent(operand)}`,
        { method: 'DELETE' },
      )) as { label?: unknown };
      write(
        `Revoked passkey "${terminalSafeText(String(result.label ?? operand))}".`,
      );
      return true;
    }
    const listing = (await requestOperatorJson(base)) as {
      enrollment?: { available?: boolean; reason?: string; rpId?: string };
      passkeys?: Array<Record<string, unknown>>;
      pending?: Array<Record<string, unknown>>;
    };
    if (json) {
      write(terminalSafeJson(listing));
      return true;
    }
    const passkeys = listing.passkeys ?? [];
    const pending = listing.pending ?? [];
    write(
      listing.enrollment?.available
        ? `Enrollment is available for ${terminalSafeText(String(listing.enrollment.rpId ?? ''))}.`
        : `Enrollment is unavailable: ${terminalSafeText(String(listing.enrollment?.reason ?? 'unknown'))}`,
    );
    write(
      passkeys.length === 0 ? 'No operator passkeys.' : 'Operator passkeys:',
    );
    for (const passkey of passkeys) {
      write(
        `  ${terminalSafeText(String(passkey.id))}  ${terminalSafeText(String(passkey.label))}  created ${new Date(Number(passkey.createdAt)).toISOString()}  last used ${passkey.lastUsedAt ? new Date(Number(passkey.lastUsedAt)).toISOString() : 'never'}`,
      );
    }
    if (passkeys.length === 1) {
      write(
        'Enroll a second passkey (a backup) so losing one does not lock you out.',
      );
    }
    if (pending.length > 0) {
      write(
        'Pending enrollment requests (compare with the code in the browser):',
      );
      for (const request of pending) {
        write(
          `  ${describePasskeyRequest(request as PasskeyRequestDetails).replace(/\n/g, '\n  ')}`,
        );
      }
      write(
        'Confirm one with: station environment operator passkeys approve <code> --device <id-prefix>',
      );
    }
    return true;
  } catch (error) {
    throw passkeyCommandFailure(error);
  }
}

/**
 * `station environment identity …` (#6019, `docs/design/local-host-trust.md`,
 * Lifecycle events): previews or replaces this Station's host identity key,
 * the key the Station app on this computer pins. Same trust as the access
 * verbs: only a Station on this machine that proves it owns this home is
 * sent the home's operator credential. A replacement is approved for the
 * identity the preview showed (`confirmPin`), after a confirmation or with
 * `--force`.
 */
const HOST_IDENTITY_ERROR_TEXT: Record<string, string> = {
  approval_requires_operator:
    "The Station did not accept this home's operator credential.",
  authentication_required:
    "The Station did not accept this home's operator credential.",
  feature_preview_disabled:
    "This Station is not serving the Station app's private connection (the pinned local host Feature Preview is off), so it has no identity key to replace.",
  host_identity_absent: 'This Station has no identity key yet.',
  identity_changed:
    "This Station's identity changed after the preview. Nothing was replaced; run the command again to review the current identity.",
  identity_not_replaced:
    'The identity key could not be replaced. The old identity, the Station apps connected under it and its listener are unchanged.',
  identity_replacement_incomplete:
    'The identity key was replaced, but not everything after it finished. Station apps connected under the old identity can no longer connect. Run `station environment identity rotate` again to finish.',
  local_operator_channel_required:
    "Send this to the Station's loopback API, not its private connection.",
  confirmation_required: 'The Station needs the identity being replaced.',
};

const HOST_IDENTITY_PIN = /^[A-Za-z0-9_-]{43}$/;

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** The preview, or undefined when the Station's answer is not one. */
function parseHostIdentityPreview(value: unknown):
  | {
      pin: string;
      listening: boolean;
      devicesToRevoke: number;
      pendingRequests: number;
    }
  | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return undefined;
  const { pin, listening, devicesToRevoke, pendingRequests } = value as Record<
    string,
    unknown
  >;
  return typeof pin === 'string' &&
    HOST_IDENTITY_PIN.test(pin) &&
    typeof listening === 'boolean' &&
    isCount(devicesToRevoke) &&
    isCount(pendingRequests)
    ? { pin, listening, devicesToRevoke, pendingRequests }
    : undefined;
}

async function runHostIdentityCommand(
  args: string[],
  dependencies: EnvironmentCommandDependencies,
): Promise<boolean> {
  const parsed = parseCoreArgs(normalizeEnvironmentArgsForParsing(args));
  if (parsed.positionals[0] !== 'identity') return false;
  const action = parsed.positionals[1] ?? 'show';
  if (
    !['show', 'rotate'].includes(action) ||
    parsed.positionals.length > 2 ||
    !allowedFlags(parsed.flags, [
      'api-base',
      'station',
      ...(action === 'show' ? ['json'] : ['force']),
    ]) ||
    (parsed.flags.json !== undefined && parsed.flags.json !== true) ||
    (parsed.flags.force !== undefined && parsed.flags.force !== true)
  ) {
    throw usageError();
  }
  const write = dependencies.stdout ?? console.log;
  const { requestOperatorJson } = await openLocalOperatorChannel(
    parsed,
    'identity',
    dependencies,
  );
  const path = '/api/pairing/local-host/identity';
  try {
    const preview = parseHostIdentityPreview(await requestOperatorJson(path));
    // Nothing is asked, let alone replaced, on an answer this cannot read.
    if (!preview)
      throw new Error(
        'Station returned a malformed identity preview. Nothing was replaced.',
      );
    const { pin, listening, devicesToRevoke, pendingRequests } = preview;
    if (action === 'show') {
      if (parsed.flags.json === true) {
        write(terminalSafeJson(preview));
        return true;
      }
      write(`Identity pin: ${pin}`);
      write(`Private connection: ${listening ? 'serving' : 'not serving'}`);
      write(
        `Replacing it would end ${devicesToRevoke} Station app connection(s) and ${pendingRequests} pending connection request(s).`,
      );
      return true;
    }
    write(`Identity pin: ${pin}`);
    write(
      `Replacing it ends ${devicesToRevoke} Station app connection(s) and ${pendingRequests} pending connection request(s). ` +
        'Every Station app on this computer must reconnect, and asks the person first.',
    );
    const confirmed = await confirmDestructiveAction(
      parsed.flags.force === true,
      "Replace this Station's identity key",
      dependencies,
    );
    if (!confirmed) {
      write('Cancelled.');
      return true;
    }
    const replaced = (await requestOperatorJson(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmPin: pin }),
    })) as Record<string, unknown> | null;
    const newPin = replaced?.pin;
    const revoked = replaced?.revokedDevices;
    if (
      typeof newPin !== 'string' ||
      !HOST_IDENTITY_PIN.test(newPin) ||
      newPin === pin ||
      replaced?.previousPin !== pin ||
      !isCount(revoked)
    ) {
      // The request was sent and may have taken effect; say so, not success.
      throw new Error(
        'Station answered the replacement with a result this command cannot read, so whether the identity changed is unknown. Run `station environment identity` to see the identity it serves now.',
      );
    }
    write(`Replaced. New identity pin: ${newPin}`);
    write(
      `Revoked ${revoked} Station app connection(s). Reconnect each Station app on this computer.`,
    );
    return true;
  } catch (error) {
    const { code, status } = error as { code?: unknown; status?: unknown };
    // An older Station has no identity route at all (src-server/AGENTS.md):
    // its 404, JSON or plain text, is not the preview refusal, which names
    // its code.
    const notFound =
      status === 404 ||
      (error instanceof Error &&
        error.message === 'Station request failed with HTTP 404.');
    if (notFound && code !== 'feature_preview_disabled')
      throw new Error(
        'This Station is too old to replace its identity key. Update Station, then run this again.',
      );
    const text =
      typeof code === 'string' ? HOST_IDENTITY_ERROR_TEXT[code] : undefined;
    throw text ? new Error(text) : error;
  }
}

async function openDeviceAccessChannel(
  parsed: ReturnType<typeof parseCoreArgs>,
  action: string,
  dependencies: EnvironmentCommandDependencies,
): Promise<DeviceAccessOperatorChannel> {
  const resolved = resolveApiBaseDetailed(parsed);
  const profile = resolved.station ? findProfile(resolved.station) : undefined;
  if (
    isLoopbackApiBase(resolved.apiBase) &&
    (!profile || profile.localService?.baseDir)
  ) {
    const local = await openLocalOperatorChannel(parsed, action, dependencies);
    return {
      request: local.requestOperatorJson,
      target: describeResolvedTargetForHuman(local.resolved),
    };
  }
  // The paired channel uses only the selected principal's credential. It
  // never reads or sends this machine's unrelated operator credential.
  if (!configureApiCredential(parsed, resolved.apiBase))
    throw new Error(
      'This Station needs a paired CLI credential. Pair with it first; its operator must explicitly grant this device access:devices to administer device access.',
    );
  const request =
    dependencies.request ??
    ((apiBase: string, path: string, init?: RequestInit) =>
      requestBareJson(apiBase, path, init, authenticatedFetch));
  return {
    target: describeResolvedTargetForHuman(resolved),
    request: async (path, init) => {
      try {
        return await request(resolved.apiBase, path, init);
      } catch (error) {
        const { status, code } = pairingErrorSignal(error);
        if (code === 'account_bound_device_route_forbidden')
          throw new Error(
            'This Station restricts account-bound guest principals to its guest routes. Device administration is outside that policy, even with access:devices. Use an operator-approved personal device or the host operator channel.',
            { cause: error },
          );
        if (status === 403)
          throw new Error(
            'Station refused this device-access action. Administration requires an explicit access:devices grant. Only the Station operator can grant or remove access:devices itself; other device permissions and legacy access:manage do not authorize administration.',
            { cause: error },
          );
        throw error;
      }
    },
  };
}

async function runLocalAccessCommand(
  args: string[],
  dependencies: EnvironmentCommandDependencies,
): Promise<boolean> {
  const parsed = parseCoreArgs(normalizeEnvironmentArgsForParsing(args));
  if (parsed.positionals[0] !== 'access') return false;

  const action = parsed.positionals[1];
  if (environmentAccessRoute(action) !== 'local') throw usageError();
  // #1796: the device-scope verbs. Validated in full, and the scope change
  // computed from the vocabulary, before any Station is contacted.
  if (action === 'scopes') {
    if (
      parsed.positionals.length !== 2 ||
      !allowedFlags(parsed.flags, ['json'])
    )
      throw usageError();
    // Needs no Station: the vocabulary is this build's own.
    (dependencies.stdout ?? console.log)(
      renderGrantableScopes({ json: parsed.flags.json === true }),
    );
    return true;
  }
  if (action === 'revoke' || action === 'remove') {
    const removalArgs = parseDeviceRemovalArgs(parsed, usageError);
    // A person at a terminal confirms after the device is resolved (so the
    // question names it); with no terminal and no --force, refuse now.
    const confirm =
      dependencies.isInteractive && dependencies.confirm
        ? dependencies.confirm
        : null;
    requireDeviceRemovalApproval(removalArgs, action, confirm);
    const channel = await openDeviceAccessChannel(parsed, action, dependencies);
    await (action === 'revoke'
      ? runDeviceRevokeCommand
      : runDeviceRemoveCommand)(
      channel,
      removalArgs,
      confirm,
      dependencies.stdout ?? console.log,
    );
    return true;
  }
  if (action === 'devices' || action === 'scope') {
    if (
      action === 'devices' &&
      (parsed.positionals.length !== 2 ||
        !allowedFlags(parsed.flags, ['api-base', 'station', 'json']) ||
        (parsed.flags.json !== undefined && parsed.flags.json !== true))
    )
      throw usageError();
    const scopeArgs =
      action === 'scope' ? parseDeviceScopeArgs(parsed, usageError) : undefined;
    const channel = await openDeviceAccessChannel(parsed, action, dependencies);
    const write = dependencies.stdout ?? console.log;
    if (scopeArgs) await runDeviceScopeCommand(channel, scopeArgs, write);
    else
      await runDevicesCommand(
        channel,
        { json: parsed.flags.json === true },
        write,
      );
    return true;
  }
  // Validate the complete command shape before resolving a profile, reading a
  // local credential, or contacting a listener. A malformed action must never
  // have observable security-service or network effects.
  if (
    action === 'list' &&
    (parsed.positionals.length !== 2 ||
      !allowedFlags(parsed.flags, ['api-base', 'station']))
  ) {
    throw usageError();
  }
  if (
    action !== 'list' &&
    (parsed.positionals.length > 3 ||
      !allowedFlags(parsed.flags, [
        'api-base',
        'station',
        'latest',
        'force',
        ...(action === 'approve'
          ? [
              'bind-person',
              'my-device',
              'bind-account',
              'personal-device',
              'scope',
              'number',
            ]
          : []),
      ]) ||
      (parsed.flags['my-device'] !== undefined &&
        parsed.flags['my-device'] !== true) ||
      (parsed.flags['bind-person'] !== undefined &&
        parsed.flags['bind-person'] !== true) ||
      (parsed.flags['bind-account'] !== undefined &&
        parsed.flags['bind-account'] !== true) ||
      (parsed.flags['personal-device'] !== undefined &&
        parsed.flags['personal-device'] !== true) ||
      (parsed.flags.latest !== undefined && parsed.flags.latest !== true) ||
      (parsed.flags.force !== undefined && parsed.flags.force !== true))
  ) {
    throw usageError();
  }
  const numberFlag = parsed.flags.number;
  let matchNumber =
    typeof numberFlag === 'string'
      ? normalizeMatchNumberEntry(numberFlag)
      : undefined;
  if (
    numberFlag !== undefined &&
    (!matchNumber || !MATCH_NUMBER_PATTERN.test(matchNumber))
  )
    throw new Error(
      '--number takes the six digits the device shows, such as 482913 or "482 913". Nothing was changed.',
    );
  const explicitId = action === 'list' ? undefined : parsed.positionals[2];
  const useLatest = action !== 'list' && parsed.flags.latest === true;
  if (explicitId && useLatest) {
    throw new Error('Provide a request id or --latest, not both.');
  }
  let bindPerson = parsed.flags['bind-person'] === true;
  let myDevice = parsed.flags['my-device'] === true;
  const bindAccount = parsed.flags['bind-account'] === true;
  const personalDevice = parsed.flags['personal-device'] === true;
  if (
    [bindPerson, bindAccount, personalDevice, myDevice].filter(Boolean).length >
    1
  ) {
    throw new Error(
      'Please use only one of --my-device, --bind-person, --bind-account, or --personal-device.',
    );
  }
  const { requestOperatorJson, resolved, apiBase } =
    await openLocalOperatorChannel(parsed, action, dependencies);

  if (action === 'list') {
    const requests = parsePairingRequestList(
      await requestOperatorJson('/api/pairing/requests'),
    );
    (dependencies.stdout ?? console.log)(
      terminalSafeJson({ requests: requests.map(pairingRequestListEntry) }),
    );
    return true;
  }

  const actionable = parsePairingRequestList(
    await requestOperatorJson('/api/pairing/requests'),
  )
    .filter((candidate) =>
      action === 'approve'
        ? candidate.status === 'pending'
        : candidate.status === 'pending' || candidate.status === 'confirmed',
    )
    .sort((left, right) => right.createdAt - left.createdAt);
  if (action === 'approve' && !explicitId && actionable.length > 1) {
    if (useLatest)
      throw new Error(
        '--latest can’t choose between waiting requests. Name one by its ID.',
      );
    const waiting = actionable.map(
      (candidate) =>
        `  ${candidate.requestId}  ${accessRequestLabel(candidate)} asks for ${terminalSafeText(candidate.scope ?? 'device access')}`,
    );
    throw new Error(
      [
        'Several access requests are waiting. Approve one by its ID:',
        ...waiting,
      ].join('\n'),
    );
  }
  if (
    useLatest &&
    actionable[0] &&
    actionable[1]?.createdAt === actionable[0].createdAt
  ) {
    throw new Error(
      'The newest access request is ambiguous. Use access list and provide the exact request id.',
    );
  }
  const selected = explicitId
    ? actionable.find(
        (candidate) =>
          candidate.requestId === explicitId ||
          candidate.offerId === explicitId,
      )
    : useLatest
      ? actionable[0]
      : actionable.length === 1
        ? actionable[0]
        : undefined;
  if (!selected) {
    if (explicitId) {
      if (action === 'approve') throw new Error(pairingApprovalCopy.decided);
      throw new Error(`No actionable access request matches ${explicitId}.`);
    }
    if (actionable.length === 0) {
      throw new Error('There are no actionable device access requests.');
    }
    throw new Error(
      'Multiple access requests are waiting. Use access list, then provide a request id or --latest.',
    );
  }

  if (myDevice && (!selected.requester || selected.accountCandidate))
    throw new Error(
      '--my-device needs an ordinary request with a verified Tailscale sign-in.',
    );
  if (bindPerson && (selected.source !== 'tailnet' || !selected.requester)) {
    throw new Error(
      'Person binding requires a request with server-verified Tailscale identity.',
    );
  }
  if (bindAccount && !selected.accountCandidate) {
    throw new Error(
      'Account binding requires a request with a current server-verified account candidate.',
    );
  }
  if (
    action === 'approve' &&
    selected.source === 'tailnet' &&
    selected.accountCandidate &&
    selected.requireAccountBinding !== true &&
    !bindPerson &&
    !personalDevice
  )
    throw new Error(
      `Choose --bind-person for their verified Tailscale sign-in, or --personal-device only for your own device. To use ${terminalSafeText(selected.accountCandidate.displayName)}’s account instead, ask them to open the invitation without Tailscale.`,
    );
  if (
    selected.accountCandidate &&
    !bindPerson &&
    !bindAccount &&
    !personalDevice
  ) {
    // Here --bind-person never works: the request is not from Tailscale, or it
    // requires the account (as an invitation does).
    throw new Error(
      selected.requireAccountBinding === true
        ? 'Choose --bind-account for their account.'
        : 'Choose --bind-account for their account, or --personal-device only for your own device. It acts as you, the Station owner, once they sign out.',
    );
  }
  if (personalDevice && !selected.accountCandidate) {
    throw new Error(
      '--personal-device is required only when a request presents an account-binding choice.',
    );
  }
  // `--scope` names what to keep of what the device asked for, as Change does
  // on the approval screens. Without it the elevated extras are left out, and
  // that is sent in full: an older Station would otherwise grant them.
  const unchosen =
    action === 'approve' && selected.scope && !bindAccount
      ? unchosenApprovalScope({
          kind: selected.kind,
          scope: selected.scope,
          source: selected.source,
        })
      : undefined;
  const keptScope =
    action === 'approve' && parsed.flags.scope !== undefined
      ? approvalKeptScope(selected, parsed.flags.scope, bindAccount)
      : unchosen === selected.scope
        ? undefined
        : unchosen;
  if (keptScope === '')
    throw new Error(
      `${accessRequestLabel(selected)} asks only for elevated access. Name what it may have: --scope=<${(selected.scope ?? '').split(' ').join(',')}>. Nothing was changed.`,
    );
  const leftOut =
    parsed.flags.scope === undefined && keptScope !== undefined
      ? deviceRequestedExtraScopes(selected.scope ?? '')
      : [];
  const asksFor = keptScope ?? selected.scope;
  const deviceLabel = `“${terminalSafeText(selected.deviceName)}”`;
  const force = parsed.flags.force === true;
  const write = dependencies.stdout ?? console.log;
  if (
    action === 'approve' &&
    selected.requester &&
    !selected.accountCandidate &&
    !bindPerson &&
    !myDevice
  ) {
    if (selected.deviceOwner === 'ask') {
      myDevice = await askWhosePhone(dependencies, selected.requester.login);
      bindPerson = !myDevice;
    } else if (selected.deviceOwner === 'person') bindPerson = true;
  }
  const ownerNotice =
    action === 'approve' &&
    selected.deviceOwner === 'operator' &&
    !selected.requester &&
    !selected.accountCandidate
      ? pairingApprovalCopy.operatorDevice
      : '';
  // The owner's own device that may work and open a terminal acts as the
  // owner, so leaving the extras out takes nothing from it.
  const granted = parsePairingScope(asksFor ?? '') ?? [];
  const actsAsOwner =
    selected.ownDeviceActsAsOwner === true &&
    (myDevice || personalDevice || selected.deviceOwner === 'operator') &&
    !bindPerson &&
    granted.includes('orchestration:operate') &&
    granted.includes('terminal:operate');
  if (leftOut.length > 0)
    write(
      actsAsOwner
        ? 'As your own device it can do everything you can do here, also run commands and skip approval prompts. To allow less, leave terminal:operate out with --scope.'
        : `Left out unless you name them with --scope: ${leftOut
            .map((token) => PAIRING_SCOPE_DESCRIPTIONS[token].label)
            .join(', ')}.`,
    );
  if (action === 'approve' && !matchNumber) {
    if (!dependencies.isInteractive)
      throw new Error(
        `Approving needs the number shown on ${accessRequestLabel(selected)}. Run this in a terminal to be asked for it, or pass --number=<six digits> with --force in a script. Nothing was changed.`,
      );
    write(
      `${accessRequestLabel(selected)} would get ${terminalSafeText(asksFor ?? 'device access')} on ${describeResolvedTargetForHuman(resolved)}.`,
    );
    if (ownerNotice) write(ownerNotice);
    const read = dependencies.readNumber ?? readTerminalAnswer;
    for (;;) {
      const entry = await read(
        `Type the number ${accessRequestLabel(selected)} shows (Enter to cancel): `,
      );
      if (!entry.trim()) {
        write('Cancelled. Nothing was changed.');
        return true;
      }
      const normalized = normalizeMatchNumberEntry(entry);
      if (MATCH_NUMBER_PATTERN.test(normalized)) {
        matchNumber = normalized;
        break;
      }
      write('That isn’t six digits. Nothing was sent.');
    }
  }
  if (!force && (action !== 'approve' || numberFlag !== undefined)) {
    if (!dependencies.isInteractive) {
      const rerunTarget =
        typeof parsed.flags.station === 'string'
          ? ` --station=${parsed.flags.station}`
          : typeof parsed.flags['api-base'] === 'string'
            ? ` --api-base=${parsed.flags['api-base']}`
            : // No target was named, so this run used the listener found in
              // this home. Name it: a host with a saved default Station would
              // otherwise rerun against that one.
              ` --api-base=${apiBase}`;
      throw new Error(
        `${action === 'approve' ? 'Approving' : 'Denying'} device access requires --force when stdin is non-interactive, ` +
          `so a script can never silently grant a stranger's device access to this Station without a human confirming ` +
          `${accessRequestLabel(selected)}${action === 'approve' && asksFor ? ` (it would get ${asksFor.split(' ').join(', ')})` : ''} first. Rerun: station environment access ${action} ${selected.requestId}${action === 'approve' ? ' --number=<six digits>' : ''}${keptScope ? ` --scope=${keptScope.split(' ').join(',')}` : ''} --force${myDevice ? ' --my-device' : bindPerson ? ' --bind-person' : bindAccount ? ' --bind-account' : personalDevice ? ' --personal-device' : ''}${rerunTarget}`,
      );
    }
    if (!dependencies.confirm) {
      throw new Error(
        'Device access approval requires an interactive confirmation handler.',
      );
    }
    const account = selected.accountCandidate;
    const explanation =
      bindAccount && account
        ? `${terminalSafeText(account.displayName)}’s device (provider ${terminalSafeText(account.issuer)}, account ID ${terminalSafeText(account.subject)}). They use Station as themselves, in the Projects they’re added to. `
        : personalDevice && account
          ? `Once ${terminalSafeText(account.displayName)} signs out there, it acts as you, the Station owner, with the access you approve here. That can include running commands on Station's computer. `
          : '';
    const loginQuestion =
      personalDevice && selected.requester
        ? `Station may also ask you whose ${terminalSafeText(selected.requester.login)} is. `
        : '';
    const confirmed = await dependencies.confirm(
      (ownerNotice ? `${ownerNotice} ` : '') +
        explanation +
        loginQuestion +
        `${action === 'approve' ? 'Approve' : 'Deny'} device access for ${accessRequestLabel(selected)} ` +
        `${action === 'approve' && asksFor ? `with ${asksFor.split(' ').join(', ')} ` : ''}` +
        `on ${describeResolvedTargetForHuman(resolved)}${bindPerson ? ` and recognize this device as ${terminalSafeText(selected.requester!.login)} when it reconnects` : ''}?`,
    );
    if (!confirmed) {
      (dependencies.stdout ?? console.log)('Cancelled.');
      return true;
    }
  }

  const path = `/api/pairing/requests/${encodeURIComponent(selected.requestId)}${
    action === 'approve' ? '/confirm' : ''
  }`;
  const approveBody = {
    ...(bindAccount
      ? { bindAccountIdentity: true }
      : bindPerson || myDevice
        ? { bindVerifiedIdentity: bindPerson }
        : {}),
    ...(keptScope !== undefined ? { scope: keptScope } : {}),
    ...(action === 'approve' ? { matchNumber } : {}),
  };
  const response = requestOperatorJson(path, {
    method: action === 'approve' ? 'POST' : 'DELETE',
    ...(Object.keys(approveBody).length > 0
      ? {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(approveBody),
        }
      : {}),
  });
  const result =
    action === 'approve'
      ? await response.catch((error: unknown) => {
          const { code, status } = pairingErrorSignal(error);
          const refusal = pairingLoginRefusal(code);
          if (refusal) throw new Error(refusal);
          if (code === 'match_number_mismatch') {
            throw new Error(
              `${pairingApprovalCopy.mismatchTitle}. ${pairingApprovalCopy.mismatchMessage(deviceLabel)}`,
            );
          }
          if (
            status === 404 ||
            status === 410 ||
            code === 'request_decided' ||
            code === 'offer_unavailable'
          )
            throw new Error(pairingApprovalCopy.decided);
          if (
            code === 'match_number_required' ||
            code === 'match_number_invalid'
          )
            throw new Error(pairingApprovalCopy.incomplete);
          throw new Error(
            'The Station could not approve this access request. Check its status before trying again.',
          );
        })
      : await response;
  if (
    bindPerson &&
    (!result ||
      typeof result !== 'object' ||
      !('personBindingApproved' in result) ||
      result.personBindingApproved !== true)
  ) {
    throw new Error(
      'Device access was approved, but this Station did not confirm person binding. Update this Station and pair again.',
    );
  }
  if (bindAccount) {
    const candidate = selected.accountCandidate!;
    const binding =
      result && typeof result === 'object' && 'principalBinding' in result
        ? result.principalBinding
        : undefined;
    if (
      !binding ||
      typeof binding !== 'object' ||
      !('kind' in binding) ||
      binding.kind !== 'account' ||
      !('issuer' in binding) ||
      binding.issuer !== candidate.issuer ||
      !('subject' in binding) ||
      binding.subject !== candidate.subject ||
      !('displayName' in binding) ||
      binding.displayName !== candidate.displayName ||
      !('approvalId' in binding) ||
      typeof binding.approvalId !== 'string' ||
      binding.approvalId.length === 0
    ) {
      throw new Error(
        'Device access was approved, but this Station did not confirm account binding. Update this Station and pair again.',
      );
    }
  }
  const updated = parsePairingRequest(result);
  const expectedStatus = action === 'approve' ? 'confirmed' : 'denied';
  if (
    updated.requestId !== selected.requestId ||
    updated.deviceName !== selected.deviceName ||
    updated.source !== selected.source ||
    updated.status !== expectedStatus
  ) {
    throw new Error('Station returned a mismatched access-request result.');
  }
  if (action === 'approve') {
    write(`Approved ${deviceLabel}.`);
    return true;
  }
  write(
    terminalSafeJson({
      requestId: updated.requestId,
      deviceName: updated.deviceName,
      source: updated.source,
      status: updated.status,
      // station#4515 review M6: names what this mutation actually acted on
      // — nested under its own key so it can never collide with the pairing
      // request's own `source` field above (same-origin/pairing-code/tailnet).
      station: {
        name: resolved.station ?? null,
        apiBase,
        resolvedVia: resolved.source,
      },
    }),
  );
  return true;
}

export async function readTerminalAnswer(question: string): Promise<string> {
  const terminal = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const inputClosed = new AbortController();
  terminal.once('close', () => inputClosed.abort());
  try {
    return await terminal.question(question, { signal: inputClosed.signal });
  } catch (error) {
    if (inputClosed.signal.aborted) return '';
    throw error;
  } finally {
    terminal.close();
  }
}

function requireSecurityService(
  dependencies: EnvironmentCommandDependencies,
): EnvironmentSecurityServiceLike {
  if (!dependencies.createService) {
    const read = async () =>
      readExistingEnvironmentSecurityRecord(dependencies.projectHome);
    const unavailable = async (): Promise<EnvironmentSecuritySnapshot> => {
      throw new Error(
        'Credential rotation and identity reset require the host management UI or repository launcher.',
      );
    };
    return {
      initialize: read,
      readExistingRecord: read,
      rotateCredential: unavailable,
      resetEnvironment: unavailable,
    };
  }
  return dependencies.createService(dependencies.projectHome);
}

/**
 * This Station's identity, for a command that only shows it. Creating one here
 * would make a new computer look used, and saving a first Station then refuses
 * because the list it should have is missing.
 */
async function readOwnRecord(
  dependencies: EnvironmentCommandDependencies,
  /** The address the person named: a Station may well run there. */
  namedAddress?: string,
): Promise<EnvironmentSecuritySnapshot> {
  const service = requireSecurityService(dependencies);
  const home = dependencies.projectHome;
  const recorded = () => existsSync(join(home, 'security', 'environment.json'));
  try {
    return await service.readExistingRecord();
  } catch (error) {
    if (recorded()) throw error;
    // One that is starting on this home makes it in a moment.
    const start = await waitForStart(home, recorded, dependencies.stderr);
    if (start === 'ready') return await service.readExistingRecord();
    throw new Error(
      start === 'long'
        ? `Station is starting, but after ${START_WAIT_MS / 1_000} seconds it still has no identity. ${terminalSafeText(lastFailedStart(home)?.says ?? '')} ${START_FAILED_ADVICE} (Home: ${terminalSafeText(home)})`.replace(
            / {2,}/g,
            ' ',
          )
        : namedAddress
          ? `This command proves itself to ${terminalSafeText(namedAddress)} with the identity in that Station's data folder, and ${terminalSafeText(home)} has none. If the Station there uses another folder, name it: STATION_HOME=<folder> station … If it has never run, start it first.`
          : `This Station has no identity yet: it gets one when it first starts. Start it, then run this again. (Home: ${terminalSafeText(home)})`,
      { cause: error },
    );
  }
}

const START_WAIT_MS = 90_000;

/**
 * Waits while a Station is on its way up on this home. The lock says so, which
 * ends with its process: a start that died costs no wait.
 */
async function waitForStart(
  home: string,
  recorded: () => boolean,
  stderr: EnvironmentCommandDependencies['stderr'] = console.error,
): Promise<'ready' | 'long' | 'none'> {
  const deadline = Date.now() + START_WAIT_MS;
  for (let said = false; ; said = true) {
    if (!homeIsLocked(home)) return recorded() ? 'ready' : 'none';
    if (recorded()) return 'ready';
    if (Date.now() >= deadline) return 'long';
    // On stderr: what this command prints may be read by a script.
    if (!said) stderr('Waiting for Station to start…');
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

function savedStationErrorValue(value: string, limit: number): string {
  return JSON.stringify(terminalSafeText(value).slice(0, limit));
}

/**
 * A saved profile chooses an existing Station home, not a bootstrap target.
 * Keep the underlying refusal as the cause for callers/diagnostics while the
 * terminal-facing message bounds both profile-controlled values.
 */
async function readSavedStationRecord(
  service: EnvironmentSecurityServiceLike,
  name: string,
  homeDir: string,
): Promise<EnvironmentSecuritySnapshot> {
  try {
    return await service.readExistingRecord();
  } catch (error) {
    throw new Error(
      `Saved Station ${savedStationErrorValue(name, 128)} recorded home ${savedStationErrorValue(homeDir, 512)} cannot be read without changing it. ` +
        'Re-run `station setup local` or fix this saved Station.',
      { cause: error },
    );
  }
}

function requireValueFlag(
  flags: Record<string, string | boolean>,
  name: string,
): string {
  const value = flags[name];
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`--${name} requires a non-empty value.`);
  }
  return value;
}

interface SshEnvironmentApiView {
  profile: {
    id: string;
    name: string;
    verifiedProjectPath?: string | null;
  };
  state: { phase: string; localUrl?: string; action?: string };
}

async function connectEnvironment(
  apiBase: string,
  id: string,
): Promise<SshEnvironmentApiView> {
  return (await requestJson<SshEnvironmentApiView>(
    apiBase,
    `/api/environments/ssh/${encodeURIComponent(id)}/connect`,
    { method: 'POST' },
  )) as SshEnvironmentApiView;
}

async function runSshEnvironmentCommand(args: string[]): Promise<boolean> {
  const parsed = parseCoreArgs(normalizeEnvironmentArgsForParsing(args));
  const action = parsed.positionals[0];
  if (
    !['hosts', 'list', 'show', 'add', 'connect', 'stop', 'remove'].includes(
      action ?? '',
    )
  ) {
    return false;
  }
  const apiBase = resolveApiBase(parsed);
  configureApiCredential(parsed, apiBase);

  if (action === 'hosts') {
    printJson(await requestJson(apiBase, '/api/environments/ssh/hosts'));
    return true;
  }
  if (action === 'list') {
    printJson(await requestJson(apiBase, '/api/environments/ssh'));
    return true;
  }
  if (action === 'show' && !parsed.positionals[1]) return false;
  if (action === 'add') {
    const remotePort = parsed.flags['remote-port'];
    const data = await requestJson(apiBase, '/api/environments/ssh', {
      method: 'POST',
      body: JSON.stringify({
        hostAlias: requireValueFlag(parsed.flags, 'ssh'),
        remoteProjectPath: requireValueFlag(parsed.flags, 'project'),
        ...(typeof parsed.flags.name === 'string'
          ? { name: parsed.flags.name }
          : {}),
        ...(typeof remotePort === 'string'
          ? { remotePort: Number(remotePort) }
          : {}),
        ...(parsed.flags.managed === true ? { launchMode: 'managed' } : {}),
      }),
    });
    printJson(data);
    return true;
  }

  const id = requirePositional(parsed, 1, 'environment id');
  if (action === 'show') {
    printJson(
      await requestJson(
        apiBase,
        `/api/environments/ssh/${encodeURIComponent(id)}`,
      ),
    );
    return true;
  }
  if (action === 'connect') {
    printJson(await connectEnvironment(apiBase, id));
    return true;
  }
  if (action === 'stop') {
    printJson(
      await requestJson(
        apiBase,
        `/api/environments/ssh/${encodeURIComponent(id)}/disconnect`,
        { method: 'POST' },
      ),
    );
    return true;
  }
  if (action === 'remove') {
    printJson(
      await requestJson(
        apiBase,
        `/api/environments/ssh/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
      ),
    );
    return true;
  }
  return false;
}
