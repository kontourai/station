#!/usr/bin/env node
/**
 * Reads an app bundle's identity from its Info.plist, XML or binary, with the
 * Python standard library. GitHub's Linux and macOS images both have it, so
 * the Nightly publishers do not need a Mac for Apple's plutil or PlistBuddy.
 *
 *     node scripts/bundle-plist.mjs check <Info.plist> <bundle id> <build> <version>
 */
import { spawnSync as defaultSpawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { invokedDirectly } from './lib/module-entry.mjs';

const KEYS = [
  'CFBundleIdentifier',
  'CFBundleVersion',
  'CFBundleShortVersionString',
];
const READER = `import json, plistlib, sys
value = plistlib.loads(sys.stdin.buffer.read())
json.dump({key: value.get(key) for key in ${JSON.stringify(KEYS)}}, sys.stdout)`;

/** The three identity fields; throws unless each is a non-empty string. */
export function readBundleIdentity(bytes, { run = defaultSpawnSync } = {}) {
  // -I: neither the working directory nor the environment supplies modules.
  const result = run('python3', ['-I', '-c', READER], {
    encoding: 'utf8',
    input: bytes,
    shell: false,
    windowsHide: true,
    timeout: 30_000,
  });
  if (result.error || result.status !== 0)
    throw new Error(
      `Info.plist could not be read: ${result.error?.message ?? String(result.stderr).trim().split('\n').at(-1)}`,
    );
  const value = JSON.parse(result.stdout);
  for (const key of KEYS)
    if (typeof value[key] !== 'string' || !value[key])
      throw new Error(`Info.plist has no ${key} string`);
  return value;
}

export function checkBundleIdentity(bytes, [identifier, build, version]) {
  const value = readBundleIdentity(bytes);
  const expected = [identifier, build, version];
  KEYS.forEach((key, index) => {
    if (!expected[index] || value[key] !== expected[index])
      throw new Error(
        `Info.plist ${key} is ${value[key]}, expected ${expected[index]}`,
      );
  });
}

if (invokedDirectly(import.meta.url)) {
  const [command, path, ...expected] = process.argv.slice(2);
  try {
    if (command !== 'check' || !path || expected.length !== 3)
      throw new Error(
        'usage: bundle-plist.mjs check <Info.plist> <bundle id> <build> <version>',
      );
    checkBundleIdentity(readFileSync(path), expected);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
