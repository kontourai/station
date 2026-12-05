/**
 * The web addresses an operator has added to this Station's allowed list.
 *
 * An allowed address is a browser origin whose pages may call this Station
 * (and so may ask it for access). The start-up list (`ALLOWED_ORIGINS` and the
 * `--allowed-origin` flag) is read-only and always wins: this list only adds
 * to it, so removing a stored address never removes one set at start-up. The
 * one origin policy (`createStationOriginPolicy`) reads both.
 *
 * Origins are normalised to scheme, host and port; anything else (a path, a
 * query, credentials, a wildcard, a scheme other than http or https) is
 * refused, because a loose entry would admit more pages than the operator
 * named. The file lives in the Station's private `security/` directory, is
 * read through the same custody checks as the other private files there, and
 * is replaced atomically. An unreadable or unsafe file admits nobody.
 */
import { join } from 'node:path';
import {
  readPrivateJsonFile,
  writePrivateJsonFileSync,
} from '../services/notifications/private-json-file.js';

export const ALLOWED_ADDRESSES_FILE = 'allowed-addresses.json';
/** Stored addresses. Adding one more is refused. */
export const ALLOWED_ADDRESS_LIMIT = 32;
const MAX_FILE_BYTES = 64 * 1024;
const RECORD_VERSION = 1;

export interface StoredAllowedAddress {
  origin: string;
  addedAt: number;
}

interface StoredAddresses {
  version: typeof RECORD_VERSION;
  addresses: StoredAllowedAddress[];
}

export type AllowedAddressAddResult =
  | { status: 'added'; address: StoredAllowedAddress }
  | { status: 'exists' }
  | { status: 'limit_reached' };

/**
 * The bare origin an operator's text names, or null when it is not one: only
 * `http:` and `https:`, a host, an optional port, and nothing after them.
 */
export function parseAllowedAddress(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const text = input.trim();
  if (text.length === 0 || text.length > 255 || /[\s*]/u.test(text))
    return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password || url.search || url.hash) return null;
  // The origin alone: after the scheme, at most one trailing slash.
  if (url.pathname !== '/' || /^https?:\/\/[^/]*\/.+/iu.test(text)) return null;
  return url.origin;
}

export class AllowedAddressStore {
  readonly #path: string;
  #cache: StoredAllowedAddress[] | undefined;

  constructor(options: { securityDir: string }) {
    this.#path = join(options.securityDir, ALLOWED_ADDRESSES_FILE);
  }

  #load(): StoredAllowedAddress[] {
    if (this.#cache) return this.#cache;
    let loaded: StoredAllowedAddress[] = [];
    try {
      const raw = readPrivateJsonFile(
        this.#path,
        MAX_FILE_BYTES,
        'Allowed addresses',
      ) as Partial<StoredAddresses> | null;
      if (raw && raw.version === RECORD_VERSION && Array.isArray(raw.addresses))
        loaded = raw.addresses.flatMap((entry) => {
          const origin = parseAllowedAddress(entry?.origin);
          return origin &&
            origin === entry.origin &&
            Number.isFinite(entry.addedAt)
            ? [{ origin, addedAt: entry.addedAt }]
            : [];
        });
    } catch {
      // An unreadable or unsafe file admits nobody; the next write replaces it.
      loaded = [];
    }
    this.#cache = loaded.slice(0, ALLOWED_ADDRESS_LIMIT);
    return this.#cache;
  }

  #save(next: StoredAllowedAddress[]): void {
    const record: StoredAddresses = {
      version: RECORD_VERSION,
      addresses: next,
    };
    writePrivateJsonFileSync(
      this.#path,
      record,
      MAX_FILE_BYTES,
      'Allowed addresses',
    );
    this.#cache = next;
  }

  list(): readonly StoredAllowedAddress[] {
    return this.#load().map((entry) => ({ ...entry }));
  }

  /** The stored origins, for the origin policy to read on every request. */
  origins(): readonly string[] {
    return this.#load().map((entry) => entry.origin);
  }

  add(origin: string, now: number): AllowedAddressAddResult {
    const current = this.#load();
    if (current.some((entry) => entry.origin === origin))
      return { status: 'exists' };
    if (current.length >= ALLOWED_ADDRESS_LIMIT)
      return { status: 'limit_reached' };
    const address = { origin, addedAt: now };
    this.#save([...current, address]);
    return { status: 'added', address: { ...address } };
  }

  /** Whether an address was stored and is now gone. */
  remove(origin: string): boolean {
    const current = this.#load();
    const next = current.filter((entry) => entry.origin !== origin);
    if (next.length === current.length) return false;
    this.#save(next);
    return true;
  }
}

const stores = new Map<string, AllowedAddressStore>();

/**
 * The one store for a Station home. The runtime's HTTP gate and its WebSocket
 * listeners each build an origin policy; sharing the store means an address
 * added through the host routes is admitted by all of them at once.
 */
export function allowedAddressStoreFor(homeDir: string): AllowedAddressStore {
  const securityDir = join(homeDir, 'security');
  let store = stores.get(securityDir);
  if (!store) {
    store = new AllowedAddressStore({ securityDir });
    stores.set(securityDir, store);
  }
  return store;
}
