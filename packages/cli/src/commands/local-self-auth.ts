import { createPrivateKey, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { StationProfile } from '@kontourai/station-contracts';
import { PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH } from '@kontourai/station-contracts/environment-security';
import {
  enrollWithPinnedHost,
  resolvePinnedHost,
} from '@kontourai/station-shared/pinned-host-client';
import {
  describePinnedHostFailure,
  homeHasHostIdentity,
} from './pinned-local-host.js';
import {
  type CliHostCredential,
  getProfileCredentialStore,
  isCliHostCredentialRef,
  newCliHostCredentialRef,
  newLocalGrantCredentialRef,
  type ProfileCredentialStore,
  readCliHostCredential,
  writeCliHostCredential,
} from './profile-credentials.js';
import {
  findProfile,
  isCredentialRefReferenced,
  registerPairedProfile,
} from './profile-store.js';

/**
 * Same-machine CLI self-authorization (#1098).
 *
 * `station setup local` installs a service and saves a default Station, but
 * until this module existed the saved binding carried no credential, so the
 * very first `station agents list` after a successful install answered
 * `authentication_required`. The authorization material was already on disk:
 * the server writes a per-boot, owner-only (0600) secret to
 * `<home>/runtime/local-grant.secret`
 * (`src-server/runtime/routes/runtime-routes.ts`, `writeLocalGrantSecretFile`)
 * and exposes `POST /.well-known/station/v1/pairing/local-grant`, which
 * exchanges possession of that exact secret — presented by a DIRECT loopback
 * caller only — for an ordinary durable paired-device credential. The desktop
 * shell has used that exact route since station#1715
 * (`src-desktop/src/lib.rs`, `station_local_self_provision`); this is the
 * CLI-side twin.
 *
 * Threat model, unchanged from the desktop's: possession of the owner-only
 * Station home is local authority already, so this mechanizes an authority
 * the caller has rather than minting a new one. The CLI-side gate this module
 * adds is the mirror of the server's loopback requirement: a profile whose
 * endpoint is not an IP-literal loopback origin is NEVER self-authorized —
 * a forwarded or LAN endpoint would let network position stand in for
 * filesystem possession, which is exactly what the server route refuses.
 *
 * One deliberate divergence from the desktop remains: before its exchange,
 * the desktop also verifies that the RUNNING desktop-owned service's live
 * status (pid, port, instance id) matches the selected profile
 * (`station_local_self_provision`'s `local_profile_not_owned` check). The CLI
 * owns no runtime and cannot consult one, so it has no equivalent check; what
 * binds the profile's home to the answering server here is the server's own
 * timing-safe comparison of the presented secret — a different home's server
 * refuses the exchange outright.
 *
 * #6019: a home with a host identity key (its Station has had the
 * `pinnedLocalHost` setting, formerly the `pinned-local-host` Feature Preview,
 * on) never takes the per-boot secret path.
 * The CLI enrolls over the pinned TLS listener instead, with purpose `cli`,
 * and keeps the credential with its identity pin under a
 * `host-enrolled:cli:` reference; `pinned-local-host.ts` sends every later
 * request there. A home with no key is exactly the case before: the private
 * connection was never on, or the Station predates it.
 */

export type LocalSelfAuthOutcome =
  | {
      status: 'authorized';
      profile: StationProfile;
      credential: string;
      /**
       * Present when the credential was issued by the pinned listener: it
       * may be sent only through `cliHostTransport` with this binding.
       */
      pinned?: CliHostCredential;
      /** Disclosed, non-fatal aftermath (e.g. unconfirmed ref retirement). */
      warning?: string;
    }
  /** The profile is not the kind this mechanism applies to; not an error. */
  | { status: 'ineligible'; reason: string }
  | { status: 'failed'; reason: string };

export interface LocalSelfAuthDependencies {
  credentialStore?: ProfileCredentialStore;
  fetchImpl?: typeof fetch;
  /** Hostname used for the paired-device name; primarily a test seam. */
  resolveHostname?: () => string;
  timeoutMs?: number;
}

/**
 * IP-literal loopback origins only — deliberately the same list
 * `isCredentialTransportAllowed` accepts for plaintext bearers, and
 * deliberately NOT `localhost`, whose resolution a name service controls.
 */
export function isLoopbackSelfAuthEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  return url.hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(url.hostname);
}

export function localGrantSecretPath(baseDir: string): string {
  return join(baseDir, 'runtime', 'local-grant.secret');
}

/**
 * A saved Station this mechanism can even apply to: an installed local
 * service (which names the home holding the secret file) reached over an
 * IP-literal loopback origin. Says nothing about whether the exchange will
 * succeed — only that attempting it is legitimate.
 */
export function isLocalSelfAuthCandidate(
  profile: Pick<StationProfile, 'endpoint' | 'localService'>,
): profile is Pick<StationProfile, 'endpoint' | 'localService'> & {
  localService: NonNullable<StationProfile['localService']>;
} {
  return (
    profile.localService !== undefined &&
    isLoopbackSelfAuthEndpoint(profile.endpoint)
  );
}

function defaultDeviceName(resolveHostname: () => string): string {
  const base = `${resolveHostname()} CLI`.trim() || 'Station CLI';
  return Array.from(base).slice(0, 64).join('');
}

/**
 * Reads the per-boot local-grant secret, exchanges it for a durable
 * paired-device credential on the server's own local-grant route, and
 * persists the result exactly the way pairing does: immutable keyring entry
 * first, then one profile-metadata commit, with the keyring entry rolled back
 * if the metadata write fails and the displaced ref retired only after the
 * commit is durable.
 *
 * Sends `clientInstanceId` with the desktop's exact semantics
 * (`resolve_local_self_provision_client_instance_id`,
 * `src-desktop/src/lib.rs`): reuse the profile's persisted value when present
 * so the server supersedes — revokes — the grant this profile no longer
 * references instead of accumulating live credentials; mint one otherwise and
 * persist it verbatim alongside the credential.
 */
export async function selfAuthorizeLocalProfile(
  profile: StationProfile,
  dependencies: LocalSelfAuthDependencies = {},
): Promise<LocalSelfAuthOutcome> {
  if (!profile.localService) {
    return {
      status: 'ineligible',
      reason: 'this saved Station has no installed local service',
    };
  }
  if (!isLoopbackSelfAuthEndpoint(profile.endpoint)) {
    return {
      status: 'ineligible',
      reason: `self-authorization requires an IP-literal loopback endpoint (this Station targets ${profile.endpoint})`,
    };
  }
  // Secret-read discipline mirrors the desktop's `read_local_grant_secret`
  // (`src-desktop/src/lib.rs`): absolute base directory only, trimmed value,
  // length bounded to what `writeLocalGrantSecretFile` can actually produce.
  const baseDir = profile.localService.baseDir;
  if (baseDir.trim().length === 0 || !isAbsolute(baseDir)) {
    return {
      status: 'failed',
      reason: `this saved Station's local service names an invalid base directory (${JSON.stringify(baseDir)})`,
    };
  }
  if (homeHasHostIdentity(baseDir)) {
    return selfAuthorizePinnedLocalProfile(profile, baseDir, dependencies);
  }
  const secretPath = localGrantSecretPath(baseDir);
  let secret: string;
  try {
    secret = readFileSync(secretPath, 'utf8').trim();
  } catch {
    return {
      status: 'failed',
      reason: `the service's local-grant secret is not readable (${secretPath}); is the service running?`,
    };
  }
  if (secret.length < 20 || secret.length > 100) {
    return {
      status: 'failed',
      reason: `the service's local-grant secret has an unexpected length (${secretPath})`,
    };
  }

  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const resolveHostname = dependencies.resolveHostname ?? hostname;
  const clientInstanceId = profile.clientInstanceId ?? randomUUID();
  const origin = new URL(profile.endpoint).origin;
  let response: Response;
  try {
    response = await fetchImpl(
      `${origin}${PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          secret,
          deviceName: defaultDeviceName(resolveHostname),
          clientInstanceId,
        }),
        signal: AbortSignal.timeout(dependencies.timeoutMs ?? 10_000),
      },
    );
  } catch {
    return {
      status: 'failed',
      reason: `could not reach ${origin} to authorize this CLI`,
    };
  }
  if (!response.ok) {
    const code = await response
      .json()
      .then((body) => {
        const error = (body as { error?: unknown } | null)?.error;
        return typeof error === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(error)
          ? error
          : `HTTP ${response.status}`;
      })
      .catch(() => `HTTP ${response.status}`);
    return {
      status: 'failed',
      reason: `the Station refused the local-grant exchange (${code})`,
    };
  }
  let exchange: { environmentId?: unknown; credential?: unknown };
  try {
    exchange = (await response.json()) as typeof exchange;
  } catch {
    return {
      status: 'failed',
      reason:
        'the Station answered the local-grant exchange with a non-JSON body',
    };
  }
  // Mirrors the desktop's exchange-response bounds byte-for-byte
  // (`src-desktop/src/lib.rs`, the `NativePairingExchangeResponse` checks).
  if (
    typeof exchange.environmentId !== 'string' ||
    exchange.environmentId.length === 0 ||
    exchange.environmentId.length > 512 ||
    typeof exchange.credential !== 'string' ||
    exchange.credential.length === 0 ||
    exchange.credential.length > 16 * 1024
  ) {
    return {
      status: 'failed',
      reason:
        'the Station answered the local-grant exchange with an invalid credential payload',
    };
  }

  const credentialStore =
    dependencies.credentialStore ?? getProfileCredentialStore();
  const credentialRef = newLocalGrantCredentialRef();
  const { credential } = exchange;
  return commitSelfAuthorization(profile, {
    environmentId: exchange.environmentId,
    credential,
    credentialRef,
    clientInstanceId,
    store: () => credentialStore.set(credentialRef, credential),
    rollback: () => credentialStore.delete(credentialRef),
    retire: (ref) => credentialStore.delete(ref),
  });
}

/**
 * Persists a self-authorization exactly the way pairing does: immutable
 * keyring entry first, then one profile-metadata commit, with the keyring
 * entry rolled back if the metadata write fails and the displaced ref
 * retired only after the commit is durable.
 */
function commitSelfAuthorization(
  profile: StationProfile,
  issued: {
    environmentId: string;
    credential: string;
    credentialRef: NonNullable<StationProfile['credentialRef']>;
    clientInstanceId: string;
    pinned?: CliHostCredential;
    store: () => void;
    rollback: () => void;
    retire: (ref: NonNullable<StationProfile['credentialRef']>) => void;
  },
): LocalSelfAuthOutcome {
  const { credentialRef, clientInstanceId } = issued;
  // Snapshot the exact named binding BEFORE the keyring write (which can
  // block on an OS keyring prompt for minutes). This is only the fast-path
  // check; the binding is enforced again AT COMMIT TIME below, the way
  // pairing enforces it, so a concurrent `station stations edit` inside the
  // keyring window can never be silently reverted by this commit.
  const current = findProfile(profile.name);
  if (!current || current.endpoint !== profile.endpoint) {
    return {
      status: 'failed',
      reason: `saved Station "${profile.name}" changed while authorizing; self-authorization was abandoned and nothing was written`,
    };
  }

  try {
    issued.store();
  } catch (error) {
    return {
      status: 'failed',
      reason: `could not store the credential in the OS credential store: ${(error as Error).message}`,
    };
  }
  let registration: ReturnType<typeof registerPairedProfile>;
  try {
    // `registerPairedProfile` re-reads the store and refuses the commit when
    // the named binding no longer byte-matches `expectedProfile` — the same
    // stale-approval guard `pairSavedStation` relies on.
    registration = registerPairedProfile(current.endpoint, {
      name: current.name,
      environmentId: issued.environmentId,
      credentialRef,
      clientInstanceId,
      expectedProfile: current,
      setupSource: current.setupSource,
    });
  } catch (error) {
    try {
      issued.rollback();
    } catch (rollbackError) {
      return {
        status: 'failed',
        reason: `saved Station metadata commit was refused (${(error as Error).message}); credential rollback also failed (${(rollbackError as Error).message})`,
      };
    }
    return {
      status: 'failed',
      reason: `saved Station metadata commit was refused and the exchanged credential was rolled back: ${(error as Error).message}`,
    };
  }
  const previousRef = current.credentialRef;
  let warning: string | undefined;
  try {
    if (
      previousRef &&
      previousRef.id !== credentialRef.id &&
      !isCredentialRefReferenced(previousRef)
    ) {
      issued.retire(previousRef);
    }
  } catch {
    // The metadata commit is durable and the new keyring ref is live; a
    // failed retirement only retains the old opaque ref, exactly as pairing
    // treats this case — and it is disclosed with pairing's exact wording.
    warning =
      'The new Station binding is active, but retirement of the replaced credential could not be confirmed.';
  }
  return {
    status: 'authorized',
    profile: registration.profile,
    credential: issued.credential,
    ...(issued.pinned ? { pinned: issued.pinned } : {}),
    ...(warning ? { warning } : {}),
  };
}

/**
 * #6019: self-authorization for a home whose Station has an identity key.
 * Enrolls over the pinned listener with purpose `cli`, so the Station
 * issues a `cli-host` credential that works only on that listener, and
 * stores it with the identity pin and home beside it in the keychain. Any
 * failure is reported; none falls back to the per-boot secret exchange.
 *
 * The device key of an earlier enrollment of this profile, under the same
 * home and identity, is reused with the profile's `clientInstanceId`, so
 * the Station replaces that device rather than adding another. Without it
 * (a first enrollment, a lost keychain entry, or a home with a new
 * identity) a new key needs a new client id: a client id belongs to the key
 * it enrolled with, and the earlier device stays listed until revoked.
 */
async function selfAuthorizePinnedLocalProfile(
  profile: StationProfile,
  home: string,
  dependencies: LocalSelfAuthDependencies,
): Promise<LocalSelfAuthOutcome> {
  const resolveHostname = dependencies.resolveHostname ?? hostname;
  const rawStore = dependencies.credentialStore;
  const previousRef = profile.credentialRef;
  const previouslyPinned =
    previousRef !== undefined && isCliHostCredentialRef(previousRef);
  let enrolled: Awaited<ReturnType<typeof enrollWithPinnedHost>>;
  let clientInstanceId: string;
  try {
    const { pin } = resolvePinnedHost(home);
    let previous: CliHostCredential | undefined;
    if (previouslyPinned && previousRef) {
      try {
        previous = readCliHostCredential(previousRef, rawStore);
      } catch {
        previous = undefined;
      }
    }
    const reuse =
      previous?.home === home &&
      previous.pin === pin &&
      profile.clientInstanceId !== undefined;
    clientInstanceId =
      reuse || !previouslyPinned
        ? (profile.clientInstanceId ?? randomUUID())
        : randomUUID();
    enrolled = await enrollWithPinnedHost({
      home,
      purpose: 'cli',
      clientId: clientInstanceId,
      deviceName: defaultDeviceName(resolveHostname),
      expectedPin: pin,
      ...(reuse && previous
        ? {
            deviceKey: createPrivateKey({
              key: Buffer.from(previous.deviceKey, 'base64url'),
              format: 'der',
              type: 'pkcs8',
            }),
          }
        : {}),
    });
  } catch (error) {
    return {
      status: 'failed',
      reason: `could not authorize this CLI over the Station's private connection: ${describePinnedHostFailure(error)}`,
    };
  }
  if (
    enrolled.environmentId.length === 0 ||
    enrolled.environmentId.length > 512 ||
    enrolled.credential.length > 16 * 1024
  ) {
    return {
      status: 'failed',
      reason:
        'the Station answered the enrollment with an invalid credential payload',
    };
  }
  const pinned: CliHostCredential = {
    credential: enrolled.credential,
    pin: enrolled.pin,
    home,
    deviceKey: enrolled.deviceKey
      .export({ format: 'der', type: 'pkcs8' })
      .toString('base64url'),
  };
  const credentialRef = newCliHostCredentialRef();
  const store = rawStore ?? getProfileCredentialStore();
  return commitSelfAuthorization(profile, {
    environmentId: enrolled.environmentId,
    credential: enrolled.credential,
    credentialRef,
    clientInstanceId,
    pinned,
    store: () => writeCliHostCredential(credentialRef, pinned, rawStore),
    rollback: () => store.delete(credentialRef),
    retire: (ref) => store.delete(ref),
  });
}

/**
 * The self-heal half of #1098: a machine holding an installed local service
 * and a credential-less saved Station (the exact state every pre-fix
 * `station setup local` left behind) heals on its next CLI command instead
 * of demanding a reinstall. `configureApiCredential` installs this resolver
 * only when no credential is in hand; the SDK awaits it before attaching
 * auth to the first request, so a successful heal authorizes that very
 * request. One attempt per process — a refused exchange leaves the request
 * unauthenticated, which fails exactly as it did before this existed.
 *
 * Beyond candidacy, healing requires `setupSource === 'local'` — the binding
 * must claim setup-local provenance. The field is a stored string, not proof
 * of who wrote it (profiles.json is user-authored; that adversary is already
 * the same-user arbitrary one the server route's threat model accepts), so
 * this is the CLI's closest available analogue of the desktop's
 * runtime-ownership check (see the module doc for the divergence): a profile
 * that does not claim it never triggers a background exchange.
 */
export function createLocalSelfHealCredentialResolver(
  stationName: string,
  origin: string,
  dependencies: LocalSelfAuthDependencies = {},
):
  | (() => Promise<
      | { credential: string; origin: string; pinned?: CliHostCredential }
      | undefined
    >)
  | undefined {
  const profile = findProfile(stationName);
  if (!profile || new URL(profile.endpoint).origin !== origin) return undefined;
  if (profile.setupSource !== 'local') return undefined;
  if (!isLocalSelfAuthCandidate(profile)) return undefined;
  const home = profile.localService.baseDir;
  if (!homeHasHostIdentity(home) && !existsSync(localGrantSecretPath(home))) {
    return undefined;
  }
  let attempt:
    | Promise<
        | { credential: string; origin: string; pinned?: CliHostCredential }
        | undefined
      >
    | undefined;
  return () => {
    attempt ??= selfAuthorizeLocalProfile(profile, dependencies).then(
      (outcome) => {
        if (outcome.status !== 'authorized') {
          // A pinned refusal is the person's to act on: say why, since the
          // request then goes unauthenticated and fails.
          if (outcome.status === 'failed' && homeHasHostIdentity(home))
            console.error(`Station CLI: ${outcome.reason}`);
          return undefined;
        }
        if (outcome.warning) console.error(outcome.warning);
        return {
          credential: outcome.credential,
          origin,
          ...(outcome.pinned ? { pinned: outcome.pinned } : {}),
        };
      },
      () => undefined,
    );
    return attempt;
  };
}
