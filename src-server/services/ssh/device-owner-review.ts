/**
 * RD-2: whose the devices and Tailscale logins on this Station are, where the
 * list of devices doesn't say so. Kept beside the device registry, never in
 * it: the registry's strict key check would make a new field unreadable to an
 * older Station.
 *
 * - `seenLogins`: a login still matters after its last chat, device, token
 *   or automation is deleted. Older readers preserve this optional field.
 * - `logins`: one record per Tailscale login, the owner's or not. It answers
 *   for everything under that login: devices tied to it, devices that asked
 *   under it, chats, automations and access tokens. A login without a record is
 *   an open question (`DevicePairingService.whoseLogin`).
 * - `ownLogin`: the login this computer itself is signed in with, as local
 *   tailscaled named it first. It is the owner's while nobody else ever had
 *   access here; a later sign-in with another one proves nothing.
 * - `legacy`: the devices without any login that were here before every device
 *   was bound to somebody (paired with a code). They are the owner's while
 *   nobody else is known, and otherwise `unconfirmed`, a non-operator, until
 *   the owner says "This is my device".
 *
 * - `forgottenDevices`: devices that were gone before Station kept whose a
 *   deleted one was, by id, with how many chats each started. Noted once, and
 *   it decides nothing: those chats stay closed. `station doctor` counts them.
 *
 * Every decision is appended to `audit`. Nothing here reads request
 * transport.
 */

import { randomUUID } from 'node:crypto';
import { closeSync, constants, fsyncSync, openSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  fsyncDirectorySync,
  renameFileSyncRetrying,
} from '@kontourai/station-shared/fs-windows-compat';
import { readIfThere } from './read-if-there.js';

export const DEVICE_OWNER_REVIEW_FILE = 'device-owner-review.json';

export type DeviceOwnerReviewAction =
  | 'confirmed-single-person'
  | 'marked-unconfirmed'
  | 'operator-confirmed'
  | 'became-station'
  | 'answered-as-device'
  | 'login-is-owners'
  | 'login-is-anothers'
  | 'login-removed';

export type LoginWhose = 'owners' | 'anothers';

export interface DeviceOwnerReviewState {
  readonly version: 1;
  readonly legacy: readonly string[];
  /** Whether the legacy devices were decided on. */
  readonly reconciled: boolean;
  readonly unconfirmed: readonly string[];
  /** Lower case, like every login here. */
  readonly ownLogin?: string;
  readonly seenLogins?: readonly string[];
  /** A guest or another Station, even after their last record is deleted. */
  readonly otherPeopleSeen?: boolean;
  /** The owner said "Somebody else's" of a login and removed its name later. */
  readonly anothersLoginRemoved?: boolean;
  readonly logins: Readonly<Record<string, LoginWhose>>;
  /**
   * The login a deleted device came under, by its id: what it made goes on
   * following the owner's answer about that login, also a corrected one.
   */
  readonly deletedDevices?: Readonly<Record<string, string>>;
  /** Absent until it was noted; empty: there were none. */
  readonly forgottenDevices?: Readonly<Record<string, number>>;
  readonly audit: readonly {
    readonly at: number;
    readonly deviceId?: string;
    readonly login?: string;
    readonly action: DeviceOwnerReviewAction;
    readonly by: 'startup-migration' | 'operator';
  }[];
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === 'string')
  );
}

function parse(raw: string): DeviceOwnerReviewState {
  const value: unknown = JSON.parse(raw);
  if (
    typeof value !== 'object' ||
    value === null ||
    (value as { version?: unknown }).version !== 1
  )
    throw new Error('device owner review state is not version 1');
  const state = value as Record<string, unknown>;
  if (
    !isStringArray(state.legacy) ||
    typeof state.reconciled !== 'boolean' ||
    !isStringArray(state.unconfirmed) ||
    !Array.isArray(state.audit) ||
    (state.otherPeopleSeen !== undefined &&
      typeof state.otherPeopleSeen !== 'boolean') ||
    (state.anothersLoginRemoved !== undefined &&
      typeof state.anothersLoginRemoved !== 'boolean') ||
    (state.seenLogins !== undefined &&
      (!isStringArray(state.seenLogins) ||
        state.seenLogins.some((name) => !name || name.trim() !== name))) ||
    (state.ownLogin !== undefined && typeof state.ownLogin !== 'string') ||
    typeof state.logins !== 'object' ||
    state.logins === null ||
    Object.values(state.logins).some(
      (whose) => whose !== 'owners' && whose !== 'anothers',
    ) ||
    (state.deletedDevices !== undefined &&
      (typeof state.deletedDevices !== 'object' ||
        state.deletedDevices === null ||
        !Object.values(state.deletedDevices).every(
          (login) => typeof login === 'string' && login !== '',
        ))) ||
    (state.forgottenDevices !== undefined &&
      (typeof state.forgottenDevices !== 'object' ||
        state.forgottenDevices === null ||
        !Object.values(state.forgottenDevices).every(Number.isInteger)))
  )
    throw new Error('device owner review state is malformed');
  return value as DeviceOwnerReviewState;
}

export class DeviceOwnerReviewStore {
  readonly #path: string;
  #state: DeviceOwnerReviewState;

  /**
   * Opens the state, taking the first-boot snapshot from `legacyDevices` when
   * the file does not exist yet. A file that exists but cannot be read fails
   * closed: startup refuses rather than treating every device as confirmed.
   */
  constructor(securityDirectory: string, legacyDevices: () => string[]) {
    this.#path = join(securityDirectory, DEVICE_OWNER_REVIEW_FILE);
    const stored = readIfThere(this.#path);
    if (stored !== undefined) {
      this.#state = parse(stored);
      return;
    }
    const legacy = legacyDevices();
    this.#state = {
      version: 1,
      legacy,
      reconciled: legacy.length === 0,
      unconfirmed: [],
      logins: {},
      audit: [],
    };
    this.#persist();
  }

  get state(): DeviceOwnerReviewState {
    return this.#state;
  }

  noteForgottenDevices(devices: Readonly<Record<string, number>>): void {
    const state = { ...this.#state, forgottenDevices: devices };
    this.#persist(state);
    this.#state = state;
  }

  /** A device without a login that waits for "This is my device". */
  isUnconfirmed(deviceId: string): boolean {
    return this.#state.unconfirmed.includes(deviceId);
  }

  #peoplePending = false;

  /** Keep the evidence this run even if the file cannot be written yet. */
  rememberPeople(logins: Iterable<string>, otherPeople: boolean): void {
    const previous = this.#state.seenLogins ?? [];
    const seenLogins = new Set(previous);
    for (const login of logins)
      if (login && login.trim() === login) seenLogins.add(login);
    if (
      seenLogins.size === previous.length &&
      (!otherPeople || this.#state.otherPeopleSeen) &&
      !this.#peoplePending
    )
      return;
    this.#state = {
      ...this.#state,
      seenLogins: [...seenLogins],
      ...(otherPeople ? { otherPeopleSeen: true } : {}),
    };
    this.#peoplePending = true;
    this.#persist();
  }

  /** The login a deleted device came under. */
  deletedDeviceLogin(deviceId: string): string | undefined {
    const devices = this.#state.deletedDevices ?? {};
    return Object.hasOwn(devices, deviceId) ? devices[deviceId] : undefined;
  }

  /**
   * Before a device's record goes. Only one without a login or account needs
   * its id kept as waiting; with a login, that login answers for it.
   */
  rememberRemovedDevice(
    deviceId: string,
    keepId: boolean,
    login?: string,
  ): void {
    if (
      this.isUnconfirmed(deviceId) === keepId &&
      this.deletedDeviceLogin(deviceId) === login
    )
      return;
    const waiting = this.#state.unconfirmed;
    const state = {
      ...this.#state,
      ...(login === undefined
        ? {}
        : {
            seenLogins: [
              ...new Set([...(this.#state.seenLogins ?? []), login]),
            ],
            deletedDevices: {
              ...this.#state.deletedDevices,
              [deviceId]: login,
            },
          }),
      unconfirmed: keepId
        ? [...waiting, deviceId]
        : waiting.filter((id) => id !== deviceId),
    };
    this.#persist(state);
    this.#state = state;
  }

  /** What is on record for a login; `undefined`: nobody has said yet. */
  whoseLogin(login: string): LoginWhose | undefined {
    const name = login.toLowerCase();
    return Object.hasOwn(this.#state.logins, name)
      ? this.#state.logins[name]
      : undefined;
  }

  /** Every login on record as the owner's (lower case). */
  ownersLogins(): string[] {
    return Object.keys(this.#state.logins).filter(
      (login) => this.#state.logins[login] === 'owners',
    );
  }

  /** This computer's own login, see {@link DeviceOwnerReviewState.ownLogin}. */
  get ownLogin(): string | undefined {
    return this.#state.ownLogin;
  }

  /** The first answer stays: what tailscaled says later proves nothing. */
  ownLoginRead(login: string): void {
    if (this.#state.ownLogin !== undefined) return;
    this.#state = { ...this.#state, ownLogin: login.toLowerCase() };
    this.#persist();
  }

  /** Records whose a login is; a later answer takes the earlier one's place. */
  answerLogin(
    login: string,
    whose: LoginWhose,
    by: 'startup-migration' | 'operator',
    now: number,
  ): void {
    const name = login.toLowerCase();
    if (this.whoseLogin(name) === whose) return;
    this.#record(
      {
        login: name,
        action: whose === 'owners' ? 'login-is-owners' : 'login-is-anothers',
        by,
      },
      now,
      { logins: { ...this.#state.logins, [name]: whose } },
    );
  }

  /**
   * Takes an answered login's name out of everything kept here. If it was
   * somebody else's, only that somebody was here stays, in the same write.
   */
  removeLogin(login: string, now: number): void {
    const name = login.toLowerCase();
    const whose = this.whoseLogin(name);
    if (whose === undefined) return;
    const without = <T>(
      record: Readonly<Record<string, T>> = {},
      drop: (key: string, value: T) => boolean,
    ) =>
      Object.fromEntries(
        Object.entries(record).filter(([key, value]) => !drop(key, value)),
      );
    const state: DeviceOwnerReviewState = {
      ...this.#state,
      logins: without(this.#state.logins, (key) => key === name),
      seenLogins: (this.#state.seenLogins ?? []).filter((key) => key !== name),
      deletedDevices: without(
        this.#state.deletedDevices,
        (_id, under) => under === name,
      ),
      ...(whose === 'anothers'
        ? { otherPeopleSeen: true, anothersLoginRemoved: true }
        : {}),
      audit: [
        ...this.#state.audit.map(({ login: of, ...entry }) =>
          of === undefined || of === name ? entry : { ...entry, login: of },
        ),
        { at: now, action: 'login-removed', by: 'operator' },
      ],
    };
    this.#persist(state);
    this.#state = state;
  }

  /**
   * Decides on the legacy devices. Nobody else here: they are the owner's, also
   * those that waited. Somebody else: each that isn't known for the owner's
   * waits. Decided once; only "nobody else" is taken again, when an answer
   * shows it.
   */
  reconcile(input: {
    otherPeopleExist: boolean;
    /** Legacy devices that still need a decision (active, without standing). */
    undecidedLegacy: readonly string[];
    now: number;
  }): void {
    const waiting = this.#state.unconfirmed;
    if (
      this.#state.reconciled &&
      (input.otherPeopleExist || waiting.length === 0)
    )
      return;
    const decided = this.#state.reconciled ? waiting : input.undecidedLegacy;
    // In memory before the write: a failed write still applies this boot's
    // decision (the safe one) and is tried again on the next start.
    this.#state = {
      ...this.#state,
      reconciled: true,
      unconfirmed: input.otherPeopleExist ? [...decided] : [],
      audit: [
        ...this.#state.audit,
        ...decided.map((deviceId) => ({
          at: input.now,
          deviceId,
          action: input.otherPeopleExist
            ? ('marked-unconfirmed' as const)
            : ('confirmed-single-person' as const),
          by: 'startup-migration' as const,
        })),
      ],
    };
    this.#persist();
  }

  /** The operator says "This is my device" for one that has no login. */
  confirm(deviceId: string, now: number): boolean {
    if (!this.isUnconfirmed(deviceId)) return false;
    this.#settleDevice(deviceId, 'operator-confirmed', now);
    return true;
  }

  /**
   * The device's connection now speaks for another Station (RD-10): it has no
   * owner to confirm.
   */
  becameStation(deviceId: string, now: number): void {
    if (this.isUnconfirmed(deviceId))
      this.#settleDevice(deviceId, 'became-station', now);
  }

  /**
   * The owner answered in person that a connection is a device of theirs:
   * that counts as "This is my device", so it is never asked about again.
   */
  answeredAsDevice(deviceId: string, now: number): void {
    this.#settleDevice(deviceId, 'answered-as-device', now);
  }

  #settleDevice(
    deviceId: string,
    action: DeviceOwnerReviewAction,
    now: number,
  ): void {
    this.#record({ deviceId, action, by: 'operator' }, now, {
      unconfirmed: this.#state.unconfirmed.filter((id) => id !== deviceId),
    });
  }

  #record(
    entry: Omit<DeviceOwnerReviewState['audit'][number], 'at'>,
    now: number,
    next: Partial<Pick<DeviceOwnerReviewState, 'unconfirmed' | 'logins'>>,
  ): void {
    const state = {
      ...this.#state,
      ...next,
      audit: [...this.#state.audit, { at: now, ...entry }],
    };
    this.#persist(state);
    this.#state = state;
  }

  #persist(state = this.#state): void {
    const temporary = join(
      dirname(this.#path),
      `.${DEVICE_OWNER_REVIEW_FILE}.${process.pid}.${randomUUID()}.tmp`,
    );
    const descriptor = openSync(
      temporary,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
      0o600,
    );
    try {
      writeSync(descriptor, `${JSON.stringify(state, null, 2)}\n`);
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    renameFileSyncRetrying(temporary, this.#path);
    // Else a power cut can bring the earlier file back.
    fsyncDirectorySync(dirname(this.#path));
    this.#peoplePending = false;
  }
}
