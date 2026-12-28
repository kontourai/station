/**
 * RD-2 one-time startup decision for devices paired before every device was
 * bound to a principal (see `DeviceOwnerReviewStore`). It reads stored facts
 * (the device registry, Project memberships, Station groups, local accounts)
 * and one host fact (this machine's own Tailscale login, from local
 * tailscaled). It never reads a request.
 *
 * - What came under a Tailscale login follows that login's record
 *   (`DevicePairingService.whoseLogin`). This computer's own is read here, and
 *   again while running if tailscaled gave no answer (`readOwnLogin`).
 * - Devices without a login are the operator's while nobody else is known;
 *   otherwise each waits for "This is my device". While only this computer's
 *   own login is missing, nothing is decided and they go on as before.
 * - Anything that fails before or during the decision decides as if another
 *   person exists (`settleDeviceOwnersAtStartup`).
 */
import {
  localAccountPeople,
  loginMayBeAnothers,
  recordedLogin,
  type StationPeopleSources,
  stationHasOtherPeople,
} from '../../services/access/station-people.js';
import type { TailscaleRunner } from '../../services/connections/tailscale-serve-exposure.js';
import type { DevicePairingService } from '../../services/ssh/device-pairing-service.js';

export interface DeviceOwnerMigrationDeps {
  readonly devicePairing: Pick<
    DevicePairingService,
    | 'listDevices'
    | 'loginsHere'
    | 'whoseLogin'
    | 'ownLogin'
    | 'ownLoginRead'
    | 'isOperatorOwnedPrincipalId'
    | 'deviceOwnersDecided'
    | 'reconcileDeviceOwners'
  >;
  readonly memberPrincipalIds: () => readonly string[];
  readonly groupPrincipalIds: () => readonly string[];
  /** This decision is taken once, so whoever was a guest before counts too. */
  readonly earlierGuests: StationPeopleSources['earlierGuests'];
  readonly recordedLogins: StationPeopleSources['recordedLogins'];
  /**
   * Every local account, enabled or not: this one-time decision counts
   * disabled guests too, whose older phones may still be in the registry.
   */
  readonly localAccountList: () => readonly { readonly disabled: boolean }[];
  /** This host's own Tailscale login, or undefined when it cannot be read. */
  readonly hostTailnetLogin: () => Promise<string | undefined>;
  readonly logger?: {
    info?(message: string, meta?: Record<string, unknown>): void;
    warn?(message: string, meta?: Record<string, unknown>): void;
  };
}

/** Asks local tailscaled who this computer is signed in as, if that is open. */
async function readOwnLogin(
  pairing: Pick<DevicePairingService, 'ownLogin' | 'ownLoginRead'>,
  hostTailnetLogin: () => Promise<string | undefined>,
): Promise<void> {
  if (pairing.ownLogin() !== undefined) return;
  const login = await hostTailnetLogin().catch(() => undefined);
  if (login) pairing.ownLoginRead(login);
}

const OWN_LOGIN_EVERY_MS = 60_000;
const OWN_LOGIN_STARTUP_EVERY_MS = 3_000;
const OWN_LOGIN_PAUSE_MS = 10_000;

/**
 * Asks again while Station runs, as long as it would settle anything: Tailscale
 * may have been off at the start, and the first device may only come now.
 */
export function ownLoginReader(
  pairing: Pick<
    DevicePairingService,
    'ownLogin' | 'ownLoginRead' | 'ownLoginWanted'
  >,
  hostTailnetLogin: () => Promise<string | undefined>,
  now: () => number = Date.now,
  timers?: NodeJS.Timeout[],
): () => Promise<void> {
  const startupUntil = now() + OWN_LOGIN_EVERY_MS;
  let nextAsk = Number.NEGATIVE_INFINITY;
  let asking: Promise<void> | undefined;
  const read = () => {
    if (asking) return asking;
    const time = now();
    if (time < nextAsk || !pairing.ownLoginWanted()) return Promise.resolve();
    // Keep route reads and retries on the same clock. Allow for jitter in
    // the three-second timer while Tailscale starts alongside Station.
    nextAsk = time + (time < startupUntil ? 2_000 : OWN_LOGIN_PAUSE_MS);
    asking = readOwnLogin(pairing, hostTailnetLogin).finally(() => {
      asking = undefined;
    });
    return asking;
  };

  if (timers && pairing.ownLogin() === undefined) {
    const startup = setInterval(() => {
      if (now() >= startupUntil || pairing.ownLogin() !== undefined) {
        clearInterval(startup);
        return;
      }
      void read();
    }, OWN_LOGIN_STARTUP_EVERY_MS);
    startup.unref?.();
    timers.push(startup);
    const again = setInterval(() => void read(), OWN_LOGIN_EVERY_MS);
    again.unref?.();
    timers.push(again);
  }
  return read;
}

export async function runDeviceOwnerMigration(
  deps: DeviceOwnerMigrationDeps,
): Promise<void> {
  const { devicePairing: pairing } = deps;
  const logins = new Set([
    ...pairing.loginsHere(),
    ...deps.recordedLogins().flatMap((id) => recordedLogin(id) ?? []),
  ]);
  // Read only when anything here came under a login at all.
  if (logins.size > 0) await readOwnLogin(pairing, deps.hostTailnetLogin);
  if (pairing.deviceOwnersDecided()) return;
  const owners = {
    whoseLogin: (login: string) => pairing.whoseLogin(login),
    ownLogin: () => pairing.ownLogin(),
  };
  const othersKnown =
    stationHasOtherPeople({
      // The logins are looked at below, whatever they came with.
      devices: () =>
        pairing
          .listDevices()
          .filter(
            ({ principalBinding }) =>
              principalBinding && 'kind' in principalBinding,
          ),
      logins: owners,
      memberPrincipalIds: deps.memberPrincipalIds,
      groupPrincipalIds: deps.groupPrincipalIds,
      localAccounts: localAccountPeople(deps.localAccountList, {
        includeDisabled: true,
      }),
    }) || deps.earlierGuests((id) => pairing.isOperatorOwnedPrincipalId(id));
  // While this computer's own login can't be read, a login here may be
  // somebody else's: a phone paired by code then waits, and is given back by
  // itself once Tailscale answers and nobody else is known.
  pairing.reconcileDeviceOwners({
    otherPeopleExist:
      othersKnown ||
      [...logins].some((login) => loginMayBeAnothers(owners, login)),
  });
}

/**
 * Startup's entry point: the decision, and if it fails anywhere, the
 * fail-closed one instead. On a Station that may have another person (any it
 * could not rule out), legacy unbound devices then wait for the operator's
 * confirmation rather than act as the operator. A decision already made this
 * boot (including one whose write failed, which is applied in memory and
 * written again on the next start) is kept.
 */
export async function settleDeviceOwnersAtStartup(
  deps: DeviceOwnerMigrationDeps,
): Promise<void> {
  try {
    await runDeviceOwnerMigration(deps);
  } catch (error) {
    deps.logger?.warn?.('Device owner review did not complete', {
      error: error instanceof Error ? error.message : String(error),
    });
    try {
      deps.devicePairing.reconcileDeviceOwners({ otherPeopleExist: true });
    } catch {
      // Nothing else can be decided this boot; the next start tries again.
    }
  }
}

/**
 * This node's own login from `tailscale status --json` (`Self.UserID` into
 * `User`), or undefined for any other shape.
 */
function parseTailscaleSelfLogin(statusJson: string): string | undefined {
  let status: unknown;
  try {
    status = JSON.parse(statusJson);
  } catch {
    return undefined;
  }
  if (typeof status !== 'object' || status === null) return undefined;
  const { Self: self, User: users } = status as {
    Self?: unknown;
    User?: unknown;
  };
  if (typeof self !== 'object' || self === null) return undefined;
  const userId = (self as { UserID?: unknown }).UserID;
  if (
    (typeof userId !== 'number' && typeof userId !== 'string') ||
    typeof users !== 'object' ||
    users === null
  )
    return undefined;
  const user = (users as Record<string, unknown>)[String(userId)];
  const login =
    typeof user === 'object' && user !== null
      ? (user as { LoginName?: unknown }).LoginName
      : undefined;
  return typeof login === 'string' && login.length > 0 ? login : undefined;
}

export async function readHostTailnetLogin(
  runner: TailscaleRunner,
): Promise<string | undefined> {
  const status = await runner(['status', '--json']);
  if (status.exitCode !== 0 || !status.stdout.trim()) return undefined;
  return parseTailscaleSelfLogin(status.stdout);
}
