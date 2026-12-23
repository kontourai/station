import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomically } from '@kontourai/station-shared/service-launcher-protocol';

const FILE = 'machine-load-sharing.json';
const SCHEMA_VERSION = 1;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
/** An approved request is exchanged within its offer's lifetime. */
const APPROVAL_TTL_MS = 30 * 60_000;
const MAX_PENDING_APPROVALS = 256;

/**
 * Which connected Stations the owner lets see how busy this machine is.
 *
 * Kept beside the device registry, not in it: that file refuses an unknown
 * key, so a field added there would lock every paired device out after a
 * rollback. Nothing is shared unless this file says so, and a file that
 * cannot be read shares nothing.
 */
export class MachineLoadSharing {
  readonly #path: string;
  readonly #now: () => number;
  /** Approved with sharing, waiting for the other Station to collect its grant. */
  readonly #approved = new Map<string, number>();
  #shared: ReadonlySet<string>;

  constructor(directory: string, now: () => number = Date.now) {
    this.#path = join(directory, FILE);
    this.#now = now;
    this.#shared = this.#read();
  }

  isShared(deviceId: string): boolean {
    return this.#shared.has(deviceId);
  }

  set(deviceId: string, shared: boolean): void {
    if (!ID.test(deviceId)) throw new Error('Invalid connection');
    if (this.#shared.has(deviceId) === shared) return;
    const next = new Set(this.#shared);
    if (shared) next.add(deviceId);
    else next.delete(deviceId);
    // On disk first: a failed write must not leave a choice only in memory.
    this.#write(next);
    this.#shared = next;
  }

  /** The approver kept sharing on for this request. Its grant has no ID yet. */
  approve(requestId: string): void {
    const now = this.#now();
    for (const [id, at] of this.#approved)
      if (now - at > APPROVAL_TTL_MS) this.#approved.delete(id);
    if (this.#approved.size < MAX_PENDING_APPROVALS)
      this.#approved.set(requestId, now);
  }

  /** The approved request became a grant. */
  issued(requestId: string, deviceId: string): void {
    const at = this.#approved.get(requestId);
    this.#approved.delete(requestId);
    if (at !== undefined && this.#now() - at <= APPROVAL_TTL_MS)
      this.set(deviceId, true);
  }

  #read(): ReadonlySet<string> {
    try {
      const value: unknown = existsSync(this.#path)
        ? JSON.parse(readFileSync(this.#path, 'utf8'))
        : undefined;
      if (typeof value !== 'object' || value === null) return new Set();
      const { schemaVersion, deviceIds } = value as Record<string, unknown>;
      return schemaVersion === SCHEMA_VERSION &&
        Array.isArray(deviceIds) &&
        deviceIds.every((id) => typeof id === 'string' && ID.test(id))
        ? new Set(deviceIds)
        : new Set();
    } catch {
      return new Set();
    }
  }

  #write(shared: ReadonlySet<string>): void {
    writeJsonAtomically(this.#path, {
      schemaVersion: SCHEMA_VERSION,
      deviceIds: [...shared].sort(),
    });
  }
}
