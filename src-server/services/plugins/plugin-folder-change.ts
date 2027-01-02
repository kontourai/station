import { randomUUID } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import {
  renamePathSyncRetrying,
  rmDirSyncRetrying,
} from '@kontourai/station-shared/fs-windows-compat';
import { computePluginTreeDigest } from '@kontourai/station-shared/plugin-tree-digest';
import { canonicalPath } from '../../utils/path-containment.js';

/**
 * Replacing or removing a plugin in the old format, which is one folder without
 * retained versions. Only whole folders move, each by one rename, within
 * `<plugins>/.replaced/<plugin>~<date>~<number>/`. Their names alone say how far
 * a change got, so one that was cut off can be settled without any record:
 *
 *   incoming   the next version, still being copied
 *   before     the folder from before, as long as it goes back by itself
 *   aside      the same folder, once the next version is complete in its place
 *   deleting   the same folder, once the plugin counts as removed
 *   failed     a next version that was taken out of the place again
 *   found      what was in the place after a cut-off, instead of `before`
 *
 * The plugin's Agents and integrations are written, or removed, only after
 * that: with `incoming`, `before` or `found` there, they are as they were. A
 * change with an `aside` or `found` ends in `<plugins>/.kept/<plugin>/`, because
 * somebody may have edited those files. The plugin's page names them, and a
 * person deletes them; the next one replaces them if nobody has touched them
 * since Station installed them. Callers hold the plugin's content lock.
 */
const CHANGES = '.replaced';
const KEPT = '.kept';
const CHANGE_NAME = /^([^.~][^~]*)~\d{4}-\d{2}-\d{2}~[0-9a-f-]{36}$/;

export interface PluginFolderChange {
  readonly plugin: string;
  readonly directory: string;
}
/** Where the version from before is once the next one is complete. */
export const replacedPluginFolder = ({ directory }: PluginFolderChange) =>
  join(directory, 'aside');

const isFolder = (path: string): boolean =>
  lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
const isThere = (path: string): boolean =>
  lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** One of Station's own folders beside the plugins; never through a link. */
function ownFolder(pluginsDir: string, ...names: string[]): string {
  let path = canonicalPath(pluginsDir);
  for (const name of names) {
    path = join(path, name);
    if (!isThere(path)) mkdirSync(path, { mode: 0o700 });
    if (!isFolder(path))
      throw new Error('Station’s own plugin storage was replaced by a link.');
  }
  return path;
}

function move(from: string, to: string): void {
  if (isThere(to)) throw new Error('Something is already in that place.');
  renamePathSyncRetrying(from, to);
}

/** Changes in this process that have not ended. */
const working = new Set<string>();

export function openPluginFolderChange(
  pluginsDir: string,
  plugin: string,
): PluginFolderChange & { readonly incoming: string } {
  const directory = join(
    ownFolder(pluginsDir, CHANGES),
    `${plugin}~${new Date().toISOString().slice(0, 10)}~${randomUUID()}`,
  );
  mkdirSync(directory, { mode: 0o700 });
  working.add(directory);
  return { plugin, directory, incoming: join(directory, 'incoming') };
}

/** Takes the plugin's folder, if any, out of its place. It can still go back. */
export function withdrawPluginFolder(
  pluginsDir: string,
  { plugin, directory }: PluginFolderChange,
): void {
  const place = join(pluginsDir, plugin);
  if (isThere(place)) move(place, join(directory, 'before'));
}

/** The same, with `incoming` in its place then. */
export function replacePluginFolder(
  pluginsDir: string,
  change: PluginFolderChange,
): void {
  withdrawPluginFolder(pluginsDir, change);
  move(join(change.directory, 'incoming'), join(pluginsDir, change.plugin));
}

/** From here on the folder from before does not go back by itself. */
export function completePluginFolder(
  { directory }: PluginFolderChange,
  name: 'aside' | 'deleting',
): void {
  const before = join(directory, 'before');
  if (isThere(before)) move(before, join(directory, name));
}

/**
 * Puts the folder from before back, if it still has to: as `before`, or as an
 * `aside` whose next version was taken out again. After a cut-off, what is in
 * its place may be somebody's own, so it is put aside and not cleared.
 */
export function returnPluginFolder(
  pluginsDir: string,
  { plugin, directory }: PluginFolderChange,
  { cutOff }: { cutOff: boolean },
): void {
  const place = join(pluginsDir, plugin);
  const at = (name: string) => join(directory, name);
  if (isThere(at('before'))) {
    if (isThere(place)) move(place, at(cutOff ? 'found' : 'failed'));
    move(at('before'), place);
  } else if (isThere(at('aside')) && isThere(at('failed')))
    move(at('aside'), place);
}

/** Takes back a change that failed in the call that made it. */
export function undoPluginFolderChange(
  pluginsDir: string,
  change: PluginFolderChange,
  { firstInstall }: { firstInstall: boolean },
): void {
  const { plugin, directory } = change;
  const place = join(pluginsDir, plugin);
  const has = (name: string) => isThere(join(directory, name));
  if (has('aside') || (firstInstall && !has('incoming')))
    if (isThere(place)) move(place, join(directory, 'failed'));
  returnPluginFolder(pluginsDir, change, { cutOff: false });
}

/** What the plugin's Agents and integrations need after a cut-off. */
export function pluginContributionsAfter({
  directory,
}: PluginFolderChange): 'untouched' | 'write' | 'remove' {
  const has = (name: string) => isThere(join(directory, name));
  if (has('deleting')) return 'remove';
  return has('incoming') || has('before') || has('found')
    ? 'untouched'
    : 'write';
}

const readText = (path: string): string | undefined =>
  isThere(path) ? readFileSync(path, 'utf8') : undefined;

/** Keeps what was replaced, and clears what Station itself put there. */
export function endPluginFolderChange(
  pluginsDir: string,
  change: PluginFolderChange,
): void {
  const { plugin, directory } = change;
  const has = (name: string) => isThere(join(directory, name));
  try {
    // The files of the version Station itself put in the place, as a digest.
    const record = join(ownFolder(pluginsDir, KEPT), `${plugin}~installed`);
    const installed = readText(record);
    if (pluginContributionsAfter(change) === 'write' && !has('failed'))
      writeFileSync(
        record,
        computePluginTreeDigest(join(pluginsDir, plugin)) ?? '',
      );
    if (has('deleting')) {
      deletePluginFilesPutAside(pluginsDir, plugin);
      rmSync(record, { force: true });
    }
    if (has('aside') || has('found')) {
      const kept = ownFolder(pluginsDir, KEPT, plugin);
      if (has('aside'))
        writeFileSync(join(directory, 'installed'), installed ?? '');
      // Earlier ones nobody has touched since Station installed them.
      for (const entry of readdirSync(kept))
        if (
          computePluginTreeDigest(join(kept, entry, 'aside')) ===
          readText(join(kept, entry, 'installed'))
        )
          rmDirSyncRetrying(join(kept, entry), {
            recursive: true,
            force: true,
          });
      move(directory, join(kept, basename(directory).slice(plugin.length + 1)));
    } else rmDirSyncRetrying(directory, { recursive: true, force: true });
  } catch {
    // The change itself has ended. The next start clears what is left of it.
  }
  leavePluginFolderChange(change);
}

/** This process works on it no more: the next start or change settles it. */
export function leavePluginFolderChange({
  directory,
}: PluginFolderChange): void {
  working.delete(directory);
}

/** Changes that were cut off, or could not be settled. */
export function unfinishedPluginFolderChanges(
  pluginsDir: string,
  plugin?: string,
): PluginFolderChange[] {
  const root = join(pluginsDir, CHANGES);
  if (!isFolder(root)) return [];
  return readdirSync(root).flatMap((entry) => {
    const name = CHANGE_NAME.exec(entry)?.[1];
    const directory = join(root, entry);
    return name !== undefined &&
      (plugin === undefined || name === plugin) &&
      isFolder(directory) &&
      !working.has(directory)
      ? [{ plugin: name, directory }]
      : [];
  });
}

/** Earlier versions of a plugin that a person may still want. */
export interface PluginFilesPutAside {
  readonly folder: string;
  readonly bytes: number;
}

function sizeOf(path: string): number {
  const entry = lstatSync(path);
  return entry.isDirectory()
    ? readdirSync(path).reduce((sum, name) => sum + sizeOf(join(path, name)), 0)
    : entry.size;
}

export function pluginFilesPutAside(
  pluginsDir: string,
  plugin: string,
): PluginFilesPutAside | undefined {
  const folder = join(pluginsDir, KEPT, plugin);
  try {
    return isFolder(join(pluginsDir, KEPT)) && isFolder(folder)
      ? { folder, bytes: sizeOf(folder) }
      : undefined;
  } catch {
    // Something in it cannot be read, or it is being deleted right now.
    return { folder, bytes: 0 };
  }
}

/** A person said so, or removed the plugin. */
export function deletePluginFilesPutAside(
  pluginsDir: string,
  plugin: string,
): void {
  if (isFolder(join(pluginsDir, KEPT)))
    rmDirSyncRetrying(join(pluginsDir, KEPT, plugin), {
      recursive: true,
      force: true,
    });
}
