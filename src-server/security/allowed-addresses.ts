/**
 * The web addresses an operator has added to this Station's allowed list.
 *
 * An allowed address is a browser origin whose pages may pair a device with
 * this Station using a code. It is pairing-only: the origin policy
 * (`createStationOriginPolicy`) hands it to the code request, the bearer
 * exchange and the address check, and to nothing else. Credentialed CORS, the
 * WebSocket listeners and every cookie-backed route read the plain policy, so
 * a page on an added address cannot call the API. The start-up list
 * (`ALLOWED_ORIGINS` and the `--allowed-origin` flag) is read-only and always
 * wins: removing a stored address never removes one set at start-up.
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
import { createLogger } from '../utils/logger.js';

const logger = createLogger({ name: 'allowed-addresses' });
const ALLOWED_ADDRESSES_FILE = 'allowed-addresses.json';
/** Stored addresses. Adding one more is refused. */
export const ALLOWED_ADDRESS_LIMIT = 32;
const MAX_FILE_BYTES = 64 * 1024;
const RECORD_VERSION = 1;

interface StoredAllowedAddress {
  origin: string;
  addedAt: number;
}

interface StoredAddresses {
  version: typeof RECORD_VERSION;
  addresses: StoredAllowedAddress[];
}

type AllowedAddressAddResult =
  | { status: 'added'; address: StoredAllowedAddress }
  | { status: 'exists' }
  | { status: 'limit_reached' };

/** `http(s)://authority`, then at most one slash: nothing the URL parser would have to discard. */
const ADDRESS_SHAPE = /^(https?):\/\/([^/?#\\@%*\p{C}\p{Z}]+)\/?$/iu;
/** A decimal port with no leading zero. A bare `:` after the host is not one. */
const ADDRESS_PORT = /^[1-9]\d{0,4}$/u;

/**
 * The bare origin an operator's text names, exactly as a browser serializes the
 * `Origin` of a page there, or null when the text is anything else.
 *
 * The text is checked as typed, before the URL parser sees it, because the
 * parser quietly discards what it finds unfit: an empty `?` or `#`, user-info,
 * a backslash read as a slash, a percent-encoded host. Each of those is
 * refused here instead of being normalised into an origin the operator did
 * not write. What remains is `http` or `https`, a host, an optional port, and
 * at most one trailing slash.
 *
 * Case and the default port are the only things normalised, as a browser does
 * (`HTTPS://Laptop.Example:443` is the origin `https://laptop.example`), and a
 * non-ASCII host becomes its ASCII form. A host the parser would rewrite into
 * a different one (`1.2.3` read as an IPv4 address, an IPv6 written long) is
 * refused, since a page there reports the rewritten form. A trailing-dot host
 * (`example.com.`) is refused too: a browser treats it as another origin that
 * nobody types on purpose, and guessing which one was meant could admit the
 * wrong page. Labels are checked on the host as it serializes, because an
 * ideographic or full-width dot in a Unicode host becomes an ordinary one only
 * after conversion.
 */
export function parseAllowedAddress(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const text = input.trim();
  if (text.length === 0 || text.length > 255) return null;
  const shape = ADDRESS_SHAPE.exec(text);
  if (!shape) return null;
  const authority = shape[2];
  // A bracketed IPv6 literal holds colons of its own: the port follows `]`.
  const hostEnd = authority.startsWith('[')
    ? authority.indexOf(']') + 1
    : authority.lastIndexOf(':') < 0
      ? authority.length
      : authority.lastIndexOf(':');
  if (hostEnd <= 0) return null;
  const host = authority.slice(0, hostEnd);
  const rest = authority.slice(hostEnd);
  if (
    rest !== '' &&
    !(rest.startsWith(':') && ADDRESS_PORT.test(rest.slice(1)))
  )
    return null;
  if (rest !== '' && Number(rest.slice(1)) > 65_535) return null;
  if (host.includes(':') !== host.startsWith('[')) return null;
  // A name has no empty label: that rules out a leading or trailing dot and a
  // doubled one. (A bracketed IPv6 literal has no dots to split.)
  if (!host.startsWith('[') && host.split('.').some((label) => label === ''))
    return null;
  let url: URL;
  try {
    url = new URL(`${shape[1].toLowerCase()}://${authority}`);
  } catch {
    return null;
  }
  // An ASCII host must come out of the parser as typed, bar case.
  if (/^\p{ASCII}+$/u.test(host) && url.hostname !== host.toLowerCase())
    return null;
  // The same rule on the serialized host: what a browser sends as `Origin`.
  if (
    !url.hostname.startsWith('[') &&
    url.hostname.split('.').some((label) => label === '')
  )
    return null;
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
      if (
        raw &&
        raw.version === RECORD_VERSION &&
        Array.isArray(raw.addresses)
      ) {
        loaded = raw.addresses.flatMap((entry) => {
          const origin = parseAllowedAddress(entry?.origin);
          return origin &&
            origin === entry.origin &&
            Number.isFinite(entry.addedAt)
            ? [{ origin, addedAt: entry.addedAt }]
            : [];
        });
        // An entry the parser now refuses stops admitting its page. Say so
        // once per load, with how many and never what they were.
        const dropped = raw.addresses.length - loaded.length;
        if (dropped > 0)
          logger.warn(
            'Ignored stored allowed addresses the address parser refuses',
            { dropped },
          );
      }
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
