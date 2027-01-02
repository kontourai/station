/**
 * Which paired device approved or widened another device, kept beside the
 * device registry, never in it: the registry's strict key check would make a
 * new field unreadable to an older Station.
 *
 * Devices a removed device approved or widened stay; the device list says who
 * approved each, and removing a device names the ones it did, so the owner can
 * remove them too. A device with no record here was paired before this was
 * kept: its approver is unknown.
 */

import { randomUUID } from 'node:crypto';
import { closeSync, constants, fsyncSync, openSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  fsyncDirectorySync,
  renameFileSyncRetrying,
} from '@kontourai/station-shared/fs-windows-compat';
import { readIfThere } from './read-if-there.js';

const DEVICE_PROVENANCE_FILE = 'device-provenance.json';

/**
 * Who approved a device: the operator in person, a paired device, or nobody
 * knows (paired before this was kept).
 */
export type DeviceApprover =
  | { readonly kind: 'operator' }
  | { readonly kind: 'device'; readonly deviceId: string }
  | { readonly kind: 'unknown' };

export interface DeviceProvenanceRecord {
  readonly approvedBy: DeviceApprover;
  /** The paired devices that later widened its access, oldest first. */
  readonly widenedBy?: readonly string[];
}

/** An Autopilot or delegation grant a paired device made. */
export interface GrantMaker {
  readonly kind: 'autopilot' | 'delegation';
  readonly deviceId: string;
}

interface DeviceProvenanceState {
  readonly version: 1;
  readonly devices: Readonly<Record<string, DeviceProvenanceRecord>>;
  /** By grant id. A grant absent here was made before this was kept. */
  readonly grants?: Readonly<Record<string, GrantMaker>>;
  /**
   * Ids of removed devices that were the operator's, so their older chats
   * stay the operator's after the record is gone. An id only: no name, no
   * credential. Device ids are random, so a new device never matches one.
   */
  readonly retiredOperatorDevices?: readonly string[];
  /**
   * By device id: how many times the connection became a Station's. What a
   * device made carries the generation it was made in.
   */
  readonly makerGenerations?: Readonly<Record<string, number>>;
  /**
   * RD-10: device records whose calls have named themselves another Station
   * (`connectedStation`). Believed because it only takes access away: what
   * reads the record without a request treats the device as that Station.
   */
  readonly namedAsStation?: readonly string[];
  /**
   * The list of devices was gone at some start. Who stood in it is not known
   * any more, and the list written since can't say so.
   */
  readonly deviceListLost?: true;
}

function isApprover(value: unknown): value is DeviceApprover {
  if (typeof value !== 'object' || value === null) return false;
  const approver = value as Record<string, unknown>;
  return (
    approver.kind === 'operator' ||
    approver.kind === 'unknown' ||
    (approver.kind === 'device' && typeof approver.deviceId === 'string')
  );
}

function parse(raw: string): DeviceProvenanceState {
  const value: unknown = JSON.parse(raw);
  if (
    typeof value !== 'object' ||
    value === null ||
    (value as { version?: unknown }).version !== 1
  )
    throw new Error('device provenance state is not version 1');
  const devices = (value as { devices?: unknown }).devices;
  if (typeof devices !== 'object' || devices === null)
    throw new Error('device provenance state is malformed');
  for (const record of Object.values(devices)) {
    const entry = record as Record<string, unknown>;
    if (
      !isApprover(entry?.approvedBy) ||
      (entry.widenedBy !== undefined &&
        !(
          Array.isArray(entry.widenedBy) &&
          entry.widenedBy.every((id) => typeof id === 'string')
        ))
    )
      throw new Error('device provenance state is malformed');
  }
  const grants = (value as { grants?: unknown }).grants;
  if (grants !== undefined) {
    if (typeof grants !== 'object' || grants === null)
      throw new Error('device provenance state is malformed');
    for (const maker of Object.values(grants)) {
      const entry = maker as Record<string, unknown>;
      if (
        (entry?.kind !== 'autopilot' && entry?.kind !== 'delegation') ||
        typeof entry.deviceId !== 'string'
      )
        throw new Error('device provenance state is malformed');
    }
  }
  const generations = (value as { makerGenerations?: unknown })
    .makerGenerations;
  if (
    generations !== undefined &&
    (typeof generations !== 'object' ||
      generations === null ||
      !Object.values(generations).every(
        (n) => typeof n === 'number' && Number.isInteger(n) && n >= 0,
      ))
  )
    throw new Error('device provenance state is malformed');
  const named = (value as { namedAsStation?: unknown }).namedAsStation;
  if (
    named !== undefined &&
    !(Array.isArray(named) && named.every((id) => typeof id === 'string'))
  )
    throw new Error('device provenance state is malformed');
  const retired = (value as { retiredOperatorDevices?: unknown })
    .retiredOperatorDevices;
  if (
    retired !== undefined &&
    !(Array.isArray(retired) && retired.every((id) => typeof id === 'string'))
  )
    throw new Error('device provenance state is malformed');
  return value as DeviceProvenanceState;
}

export class DeviceProvenanceStore {
  readonly #path: string;
  #state: DeviceProvenanceState;

  /** A file that exists but cannot be read fails closed: startup refuses. */
  constructor(securityDirectory: string) {
    this.#path = join(securityDirectory, DEVICE_PROVENANCE_FILE);
    const stored = readIfThere(this.#path);
    this.#state =
      stored === undefined ? { version: 1, devices: {} } : parse(stored);
  }

  /** Who approved `deviceId`; unknown for a device paired before this. */
  record(deviceId: string): DeviceProvenanceRecord {
    return this.#state.devices[deviceId] ?? { approvedBy: { kind: 'unknown' } };
  }

  approved(deviceId: string, approvedBy: DeviceApprover): void {
    this.#write(deviceId, { approvedBy });
  }

  widened(deviceId: string, byDeviceId: string): void {
    const current = this.#state.devices[deviceId];
    this.#write(deviceId, {
      // Approved before this was kept: still unknown, and widened since.
      approvedBy: current?.approvedBy ?? { kind: 'unknown' },
      widenedBy: [
        ...(current?.widenedBy ?? []).filter((id) => id !== byDeviceId),
        byDeviceId,
      ],
    });
  }

  /** Devices `byDeviceId` approved or widened. */
  preparedBy(byDeviceId: string): string[] {
    return Object.entries(this.#state.devices)
      .filter(
        ([, record]) =>
          (record.approvedBy.kind === 'device' &&
            record.approvedBy.deviceId === byDeviceId) ||
          record.widenedBy?.includes(byDeviceId),
      )
      .map(([deviceId]) => deviceId);
  }

  grantMade(grantId: string, maker: GrantMaker): void {
    this.#state = {
      ...this.#state,
      grants: { ...(this.#state.grants ?? {}), [grantId]: { ...maker } },
    };
    this.#persist();
  }

  /** The device that made a grant; `undefined` when unknown or the operator. */
  grantMaker(grantId: string): GrantMaker | undefined {
    return this.#state.grants?.[grantId];
  }

  /** Grants `byDeviceId` made. */
  grantsMadeBy(byDeviceId: string): { kind: GrantMaker['kind']; id: string }[] {
    return Object.entries(this.#state.grants ?? {})
      .filter(([, maker]) => maker.deviceId === byDeviceId)
      .map(([id, maker]) => ({ kind: maker.kind, id }));
  }

  /** A removed device that was the operator's: its history stays theirs. */
  retireOperatorDevice(deviceId: string): void {
    if (this.isRetiredOperatorDevice(deviceId)) return;
    this.#state = {
      ...this.#state,
      retiredOperatorDevices: [
        ...(this.#state.retiredOperatorDevices ?? []),
        deviceId,
      ],
    };
    this.#persist();
  }

  makerGeneration(deviceId: string): number {
    return this.#state.makerGenerations?.[deviceId] ?? 0;
  }

  /** What the device made so far ends for good. */
  endMakerGeneration(deviceId: string): void {
    this.#state = {
      ...this.#state,
      makerGenerations: {
        ...(this.#state.makerGenerations ?? {}),
        [deviceId]: this.makerGeneration(deviceId) + 1,
      },
    };
    this.#persist();
  }

  namedAsStation(deviceId: string): void {
    if (this.isNamedAsStation(deviceId)) return;
    this.#state = {
      ...this.#state,
      namedAsStation: [...(this.#state.namedAsStation ?? []), deviceId],
    };
    this.#persist();
  }

  isNamedAsStation(deviceId: string): boolean {
    return this.#state.namedAsStation?.includes(deviceId) === true;
  }

  retiredOperatorDeviceIds(): readonly string[] {
    return this.#state.retiredOperatorDevices ?? [];
  }

  get deviceListLost(): boolean {
    return this.#state.deviceListLost === true;
  }

  rememberDeviceListLost(): void {
    if (this.deviceListLost) return;
    this.#state = { ...this.#state, deviceListLost: true };
    this.#persist();
  }

  isRetiredOperatorDevice(deviceId: string): boolean {
    return this.#state.retiredOperatorDevices?.includes(deviceId) === true;
  }

  #write(deviceId: string, record: DeviceProvenanceRecord): void {
    this.#state = {
      ...this.#state,
      devices: { ...this.#state.devices, [deviceId]: record },
    };
    this.#persist();
  }

  #persist(): void {
    const temporary = join(
      dirname(this.#path),
      `.${DEVICE_PROVENANCE_FILE}.${process.pid}.${randomUUID()}.tmp`,
    );
    const descriptor = openSync(
      temporary,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
      0o600,
    );
    try {
      writeSync(descriptor, `${JSON.stringify(this.#state, null, 2)}\n`);
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    renameFileSyncRetrying(temporary, this.#path);
    // Else a power cut can bring the earlier file back.
    fsyncDirectorySync(dirname(this.#path));
  }
}
