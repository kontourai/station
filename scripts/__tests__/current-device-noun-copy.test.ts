/**
 * Ratchet: user-facing copy names the device the person is holding through
 * `currentDeviceNoun()` (packages/connect/src/core/currentDevice.ts), never
 * as a hardcoded "this browser" or "this computer". The phone and tablet
 * apps have no browser, and the desktop app is not one either.
 *
 * Every hardcoded current-device noun left in UI copy is listed, with why it
 * is right where it is, in `scripts/current-device-noun-allowlist.json`. A new
 * one fails here: name the current device with the helper, or, when the copy
 * really is about the Station's host machine or renders on one platform only,
 * add it to the allowlist under that class for review.
 *
 * Copy is read the way the UI copy gates read it (`collectUiCopy`), so
 * comments, identifiers, `code` text and log calls never count. "Browser"
 * with a capital B is the Browser pane, a product noun, and does not count.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectUiCopy } from '../ui-copy-length.mjs';

const REPOSITORY = resolve(import.meta.dirname, '../..');
const ROOTS = [
  'src-ui/src',
  'packages/connect/src/react',
  'packages/sdk/src/components',
];
const EXCLUDED_FILE =
  /(?:^|\/)(?:__tests__|__fixtures__|__mocks__|stories)\/|\.(?:test|spec|stories)\.[cm]?tsx?$/;
const DEVICE_NOUN = /\b[Tt]his (?:computer|browser|Mac|PC)\b/;

interface AllowlistEntry {
  class: string;
  text: string;
}
interface Allowlist {
  version: number;
  classes: Record<string, string>;
  files: Record<string, AllowlistEntry[]>;
}

const allowlist: Allowlist = JSON.parse(
  readFileSync(
    join(REPOSITORY, 'scripts/current-device-noun-allowlist.json'),
    'utf8',
  ),
);

/** Each piece of copy in one file that hardcodes a current-device noun. */
function hardcodedDeviceNouns(file: string, source: string): string[] {
  return collectUiCopy(file, source, { words: true, accessibleNames: true })
    .map(({ text }) => text)
    .filter((text) => DEVICE_NOUN.test(text));
}

function sourceFiles(directory: string): string[] {
  return readdirSync(join(REPOSITORY, directory), {
    withFileTypes: true,
  }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !EXCLUDED_FILE.test(path)
      ? [path]
      : [];
  });
}

const key = (file: string, text: string) => `${file} · "${text}"`;

describe('hardcoded current-device nouns in UI copy', () => {
  it('catches the noun wherever copy carries it', () => {
    const source = `
      export function View({ copied }: { copied: boolean }) {
        toast.error('This browser refused clipboard access.');
        const note = \`Saved in this browser only, \${count} rows\`;
        return (
          <section>
            <p>Run Station on this computer.</p>
            <button aria-label="Forget this browser" title={copied ? 'Copied' : 'Trust this Mac first'}>
              Approve this PC
            </button>
            <span>Allow access in this browser’s settings.</span>
          </section>
        );
      }
    `;
    expect(hardcodedDeviceNouns('src-ui/src/View.tsx', source).sort()).toEqual(
      [
        'Run Station on this computer.',
        'Approve this PC',
        'Allow access in this browser’s settings.',
        'Forget this browser',
        'Trust this Mac first',
        'This browser refused clipboard access.',
        'Saved in this browser only, rows',
      ].sort(),
    );
  });

  it('leaves comments, identifiers, code, logs, the Browser pane and the helper alone', () => {
    const source = `
      // This browser keeps its outbox in IndexedDB.
      /** Runs on this computer. */
      const thisBrowser = detect();
      export function View() {
        console.warn('this browser refused storage');
        const noun = currentDeviceNoun();
        return (
          <section>
            <code>this computer</code>
            <p>Open this Browser pane in a new tab.</p>
            <p>{\`\${noun.sentenceStart} refused clipboard access.\`}</p>
            <p>Saved {noun.location} only.</p>
            <p>Connect this device to the Station.</p>
          </section>
        );
      }
    `;
    expect(hardcodedDeviceNouns('src-ui/src/View.tsx', source)).toEqual([]);
  });

  it('gives every allowed noun one of the reviewed classes', () => {
    expect(Object.keys(allowlist.classes)).toEqual([
      'desktop-only',
      'web-only',
      'host',
      'not-a-device',
    ]);
    for (const [file, entries] of Object.entries(allowlist.files))
      for (const entry of entries)
        expect(
          allowlist.classes[entry.class],
          `${key(file, entry.text)} has class "${entry.class}"`,
        ).toBeTypeOf('string');
  });

  it('finds no hardcoded current-device noun outside the allowlist', () => {
    const found: string[] = [];
    for (const file of ROOTS.flatMap(sourceFiles).sort())
      for (const text of hardcodedDeviceNouns(
        file,
        readFileSync(join(REPOSITORY, file), 'utf8'),
      ))
        found.push(key(file, text));
    const allowed = Object.entries(allowlist.files).flatMap(([file, entries]) =>
      entries.map((entry) => key(file, entry.text)),
    );
    const remaining = [...allowed];
    const added = found.filter((entry) => {
      const index = remaining.indexOf(entry);
      if (index === -1) return true;
      remaining.splice(index, 1);
      return false;
    });
    expect(
      added,
      'Name the device the person is using with currentDeviceNoun() from @kontourai/station-connect/current-device. Only copy about the Station host, or copy that renders on one platform, belongs in scripts/current-device-noun-allowlist.json.',
    ).toEqual([]);
    expect(
      remaining,
      'This copy changed or is gone: update or remove its allowlist entry.',
    ).toEqual([]);
  });
});
