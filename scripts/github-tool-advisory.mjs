#!/usr/bin/env node
// Whether the `gh` Station fetches for people is named in one of GitHub's own
// published notices about it. Red means: a newer pin in github-tool.ts.
import { readFileSync } from 'node:fs';
import { invokedDirectly } from './lib/module-entry.mjs';

const PINNED = new URL(
  '../src-server/services/setup/github-tool.ts',
  import.meta.url,
);
const NOTICES =
  'https://api.github.com/repos/cli/cli/security-advisories?state=published&per_page=100';

export function pinnedVersion(source = readFileSync(PINNED, 'utf8')) {
  const version = /^const VERSION = '(\d+\.\d+\.\d+)';$/m.exec(source)?.[1];
  if (!version) throw new Error('github-tool.ts names no version');
  return version;
}

function parts(version) {
  const found = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  if (!found) throw new Error(`Not a version: ${version}`);
  return found.slice(1).map(Number);
}

function compare(left, right) {
  const [a, b] = [parts(left), parts(right)];
  const at = a.findIndex((part, index) => part !== b[index]);
  return at < 0 ? 0 : a[at] - b[at];
}

const HOLDS = {
  '<': (order) => order < 0,
  '<=': (order) => order <= 0,
  '>': (order) => order > 0,
  '>=': (order) => order >= 0,
  '=': (order) => order === 0,
};

/** `>= v2.97.0, <= v2.105.0`: every part has to hold. */
function inRange(version, range) {
  return range.split(',').every((part) => {
    const found = /^\s*(<=|>=|<|>|=)?\s*(v?\d+\.\d+\.\d+)\s*$/.exec(part);
    if (!found) throw new Error(`A range nobody here can read: ${range}`);
    return HOLDS[found[1] ?? '='](compare(version, found[2]));
  });
}

/**
 * The notices that name this version. A range can be open at its end and give
 * the version that mends it beside it, so both are asked. One that can't be
 * read is an error, never "not named".
 */
export function noticesNaming(version, notices) {
  if (!Array.isArray(notices)) throw new Error('GitHub sent no list');
  return notices.filter(({ vulnerabilities, withdrawn_at: withdrawn }) => {
    if (withdrawn) return false;
    if (!Array.isArray(vulnerabilities) || vulnerabilities.length === 0)
      throw new Error('A notice without versions');
    return vulnerabilities.some(
      ({ vulnerable_version_range: range, patched_versions: patched }) => {
        if (!range) throw new Error('A notice without versions');
        const mended = /^v?\d+\.\d+\.\d+$/.test(patched?.trim() ?? '');
        return (
          inRange(version, range) && !(mended && compare(version, patched) >= 0)
        );
      },
    );
  });
}

export async function readNotices(
  get = fetch,
  token = process.env.GITHUB_TOKEN,
) {
  const all = [];
  let next = NOTICES;
  for (let page = 0; next; page += 1) {
    if (page === 20) throw new Error('More pages of notices than expected');
    const answer = await get(next, {
      headers: {
        accept: 'application/vnd.github+json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(30_000),
    });
    if (!answer.ok) throw new Error(`GitHub answered HTTP ${answer.status}`);
    all.push(...(await answer.json()));
    next = /<([^>]+)>;\s*rel="next"/.exec(
      answer.headers.get('link') ?? '',
    )?.[1];
    // The token goes to GitHub's own API and nowhere else.
    if (next && new URL(next).origin !== 'https://api.github.com')
      throw new Error('The next page is at another address');
  }
  return all;
}

if (invokedDirectly(import.meta.url)) {
  const version = pinnedVersion();
  const notices = await readNotices();
  const named = noticesNaming(version, notices);
  for (const { severity, summary, html_url: url } of named)
    console.error(`gh ${version}: ${severity} — ${summary} (${url})`);
  console.log(
    `gh ${version}: named in ${named.length} of ${notices.length} published notices.`,
  );
  process.exitCode = named.length > 0 ? 1 : 0;
}
