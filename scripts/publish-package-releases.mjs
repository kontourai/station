#!/usr/bin/env node
/**
 * Creates the GitHub release of every npm package a publish run shipped.
 *
 * The changesets action can do this itself, but it never says whether a
 * release is the repository's latest one, so GitHub decided: on 1 October
 * 2026 `@kontourai/station-sdk@0.8.0` became "Latest" on the page where
 * people look for Station. Only a Stable release of Station may be that
 * (scripts/publish-mobile-feed-transaction.sh), so each package release is
 * created here with `--latest=false`.
 *
 * The action pushes the tags first (`push-git-tags`). A release that already
 * exists is left alone, so a repeated run finishes what an earlier one began.
 *
 *   PUBLISHED_PACKAGES='[{"name":"…","version":"…"}]' \
 *     node scripts/publish-package-releases.mjs --repository owner/name
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { invokedDirectly } from './lib/module-entry.mjs';
import { parsePublishedPackages } from './lib/parse-published-packages.mjs';

/** The part of a changelog under `## <version>`, or null without one. */
export function changelogEntry(changelog, version) {
  const lines = changelog.split('\n');
  const start = lines.findIndex((line) => line.trim() === `## ${version}`);
  if (start === -1) return null;
  const next = lines.findIndex(
    (line, index) => index > start && line.startsWith('## '),
  );
  return lines
    .slice(start + 1, next === -1 ? undefined : next)
    .join('\n')
    .trim();
}

/** The workspace directory of each package name, from its package.json. */
function packageDirectories(root) {
  const directories = new Map();
  for (const entry of readdirSync(join(root, 'packages'))) {
    const manifest = join(root, 'packages', entry, 'package.json');
    if (existsSync(manifest))
      directories.set(
        JSON.parse(readFileSync(manifest, 'utf8')).name,
        dirname(manifest),
      );
  }
  return directories;
}

function gh(args, input) {
  return spawnSync('gh', args, {
    encoding: 'utf8',
    input,
    windowsHide: true,
  });
}

export function publishPackageReleases({ published, repository, root }) {
  const directories = packageDirectories(root);
  for (const { name, version } of parsePublishedPackages(published)) {
    const tag = `${name}@${version}`;
    const directory = directories.get(name);
    if (!directory) throw new Error(`no workspace package is named ${name}`);
    const changelog = join(directory, 'CHANGELOG.md');
    if (!existsSync(changelog)) {
      console.log(`${tag}: no changelog, so no release`);
      continue;
    }
    const notes = changelogEntry(readFileSync(changelog, 'utf8'), version);
    if (notes === null)
      throw new Error(`${changelog} has no entry for ${version}`);
    if (gh(['release', 'view', tag, '--repo', repository]).status === 0) {
      console.log(`${tag}: its release already exists`);
      continue;
    }
    const created = gh(
      [
        ...['release', 'create', tag, '--repo', repository, '--verify-tag'],
        ...['--title', tag, '--notes-file', '-', '--latest=false'],
        ...(version.includes('-') ? ['--prerelease'] : []),
      ],
      notes,
    );
    if (created.status !== 0)
      throw new Error(`${tag}: ${created.stderr || created.error?.message}`);
    console.log(`${tag}: created`);
  }
}

if (invokedDirectly(import.meta.url)) {
  const { values } = parseArgs({ options: { repository: { type: 'string' } } });
  if (!values.repository)
    throw new Error('--repository owner/name is required');
  publishPackageReleases({
    published: process.env.PUBLISHED_PACKAGES,
    repository: values.repository,
    root: resolve(import.meta.dirname, '..'),
  });
}
