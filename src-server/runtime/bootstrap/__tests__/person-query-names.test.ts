/**
 * A person may send only query names reviewed to narrow the answer
 * (`PERSON_QUERY_NAMES`); every other name is refused. So that a member's
 * screen never breaks unnoticed, this collects the query names the app and
 * the SDK really send, from their source, and fails when one sent to an
 * address open to people is not on that list.
 *
 * The scan reads every query name the client code builds: `searchParams`
 * and `URLSearchParams` calls, `URLSearchParams({ … })` objects and pairs,
 * and `?name=` / `&name=` in string and template literals. Each is tied to
 * the Station address nearest to it in the same file, and that address is
 * asked of the person gate's own rule. A name the scan cannot tie to an
 * address is reported too, unless it is one the person list or the reviewed
 * exceptions below already name.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  accountBoundProjectRouteMayPass,
  PERSON_QUERY_NAMES,
  personRouteAllowed,
} from '../account-bound-device-gate.js';

const ROOT = join(import.meta.dirname, '../../../..');
const SOURCES = ['packages/sdk/src', 'src-ui/src'];

/**
 * Names the scan ties to a person-open address that a person still may not
 * send, each with why: the address it really goes to is the owner's.
 */
const OWNER_ADDRESS_NAMES: Readonly<Record<string, string>> = {
  path: '`GET /api/projects/icon-candidates?path=` reads artwork from the owner’s disk; the Project guard refuses it to a person as an unknown Project.',
};

interface Sent {
  name: string;
  file: string;
  line: number;
  address?: string;
}

function sourceFiles(): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) {
        if (entry !== '__tests__' && entry !== 'node_modules') walk(path);
      } else if (
        /\.tsx?$/.test(entry) &&
        !/\.(test|spec)\.tsx?$/.test(entry) &&
        !entry.endsWith('.d.ts')
      )
        files.push(path);
    }
  };
  for (const dir of SOURCES) walk(join(ROOT, dir));
  return files;
}

const ADDRESS = /(\/(?:api|events|monitoring|notifications)[^`'"?\s]*)/;

function scan(): Sent[] {
  const sent: Sent[] = [];
  for (const file of sourceFiles()) {
    const lines = readFileSync(file, 'utf8').split('\n');
    const nearestAddress = (at: number) => {
      for (let distance = 0; distance <= 15; distance += 1)
        for (const index of [at - distance, at + distance]) {
          const match = lines[index]?.match(ADDRESS);
          if (match) return match[1];
        }
      return undefined;
    };
    lines.forEach((line, index) => {
      const names = new Set<string>();
      for (const match of line.matchAll(
        /\.(?:set|append)\(\s*['"]([A-Za-z_][\w-]*)['"]/g,
      ))
        if (/searchParams|params|query|search|qs/i.test(line))
          names.add(match[1]!);
      if (/[`'"]/.test(line))
        for (const match of line.matchAll(/[?&]([A-Za-z_][\w-]*)=/g))
          names.add(match[1]!);
      const object = line.match(/new URLSearchParams\(\{([^}]*)\}?/);
      if (object)
        for (const part of object[1]!.split(',')) {
          const key = part.trim().match(/^([A-Za-z_]\w*)\s*(?::|$)/);
          if (key) names.add(key[1]!);
        }
      if (/URLSearchParams/.test(line))
        for (const match of line.matchAll(
          /\[\s*['"]([A-Za-z_][\w-]*)['"]\s*,/g,
        ))
          names.add(match[1]!);
      for (const name of names)
        sent.push({
          name,
          file: relative(ROOT, file),
          line: index + 1,
          address: nearestAddress(index),
        });
    });
  }
  return sent;
}

/** An address with its `${…}` parts filled in, as a request would carry it. */
const concrete = (address: string) =>
  address.replace(/\$\{[^}]*\}/g, 'x').replace(/\/+$/, '') || '/';

function openToPeople(address: string): boolean {
  const request = new Request(`http://station.test${address}`);
  return ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].some(
    (method) =>
      accountBoundProjectRouteMayPass(method, address) &&
      personRouteAllowed(method, address, request, false),
  );
}

describe('the query names a person may send', () => {
  const sent = scan();

  test('the scan reads the client code it is meant to (control)', () => {
    expect(sent.length).toBeGreaterThan(200);
    const seen = (name: string, address: string) =>
      sent.some(
        (item) => item.name === name && item.address?.startsWith(address),
      );
    // Known sends, one per way of building a query.
    expect(seen('includeGeneral', '/api/orchestration/events')).toBe(true);
    expect(seen('days', '/api/insights')).toBe(true);
    expect(seen('eventId', '/api/orchestration/sessions/')).toBe(true);
    expect(sent.some((item) => item.name === 'channel')).toBe(true);
  });

  test('every name the app sends to an address open to people is on the reviewed list', () => {
    const missing = sent.filter((item) => {
      if (!item.address) return false;
      const address = concrete(item.address);
      return (
        openToPeople(address) &&
        !PERSON_QUERY_NAMES.has(item.name) &&
        !(item.name in OWNER_ADDRESS_NAMES)
      );
    });
    expect(
      missing.map(
        (item) =>
          `${item.name} → ${concrete(item.address!)} (${item.file}:${item.line})`,
      ),
    ).toEqual([]);
  });

  test('each reviewed exception is still sent somewhere, so none outlives its reason', () => {
    for (const name of Object.keys(OWNER_ADDRESS_NAMES))
      expect(
        sent.some((item) => item.name === name),
        name,
      ).toBe(true);
  });

  test('the names that would read another owner’s rows are never on the list', () => {
    for (const name of ['userId', 'owner', 'all', 'environmentId'])
      expect(PERSON_QUERY_NAMES.has(name), name).toBe(false);
  });
});
