import { randomUUID } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { isCanonicalPluginId } from '@kontourai/station-contracts/plugin';
import { canonicalPath } from '../../utils/path-containment.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const WINDOWS_DEVICE_STEM = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
function localPluginStorageKey(pluginId: string): string {
  if (!isCanonicalPluginId(pluginId))
    throw new PluginIncarnationError('unsafe-pointer');
  return `plugin-${pluginId}`;
}
function selectionAlias(parent: string, pluginId: string): string {
  return WINDOWS_DEVICE_STEM.test(pluginId)
    ? join(parent, '.selected', localPluginStorageKey(pluginId))
    : join(parent, pluginId);
}
export function localManagedPluginAliases(pluginsDir: string): string[] {
  const root = join(canonicalPath(pluginsDir), '.selected');
  if (!existsSync(root)) return [];
  directory(root);
  return readdirSync(root, { withFileTypes: true })
    .filter(
      (entry) => entry.isSymbolicLink() && entry.name.startsWith('plugin-'),
    )
    .map((entry) => entry.name.slice(7))
    .filter((id) => isCanonicalPluginId(id) && WINDOWS_DEVICE_STEM.test(id));
}
export interface InstalledPluginRoot {
  readonly kind: 'legacy' | 'incarnation';
  readonly packageRoot: string;
  readonly generation: string | null;
  readonly dataRoot: string | null;
  readonly dataScope: string | null;
}

export class PluginIncarnationError extends Error {
  constructor(
    readonly reason:
      | 'unsafe-pointer'
      | 'migration-required'
      | 'data-migration-required',
  ) {
    super(
      reason === 'data-migration-required'
        ? 'Plugin update requires data migration. The current version and its data remain active; no live data was copied or deleted.'
        : reason === 'migration-required'
          ? 'This plugin predates retained generations. Stop its work and migrate it explicitly before update or removal; Station will not rename a possibly live package.'
          : 'Plugin installation pointer is unsafe or changed. Repair the installation before retrying.',
    );
    this.name = 'PluginIncarnationError';
  }
}

/** Station selects this plugin, but its files are no longer in the folder. */
export class PluginFilesMissingError extends Error {
  readonly code = 'ENOENT';
  constructor(
    message = 'This plugin’s files are missing from Station’s data folder.',
  ) {
    super(message);
    this.name = 'PluginFilesMissingError';
  }
}

/** Its files differ from the installed ones, or can't be compared. */
export class PluginFilesChangedError extends Error {
  constructor() {
    super(
      'This plugin’s files are not the ones that were installed, so Station does not run it.',
    );
    this.name = 'PluginFilesChangedError';
  }
}

/** Station stopped while changing it, and could not put it right by itself. */
export class PluginChangeUnfinishedError extends Error {
  constructor() {
    super(
      'Station stopped while changing this plugin and couldn’t finish or take it back.',
    );
    this.name = 'PluginChangeUnfinishedError';
  }
}

/** Its code is there, what it had stored is not. */
export class PluginDataMissingError extends PluginFilesMissingError {
  constructor() {
    super(
      'What this plugin had stored is missing from Station’s data folder. Put it back, or remove the plugin and install it again to start empty.',
    );
    this.name = 'PluginDataMissingError';
  }
}

/** Station's own record says where it is; this only looks. */
export function pluginPlaceState(
  pluginsDir: string,
  pluginId: string,
  selected: { generation: string; dataScope: string },
): 'whole' | 'data-missing' | 'files-missing' {
  const key = localPluginStorageKey(pluginId);
  const root = join(pluginsDir, '.generations', key, selected.generation);
  if (!existsSync(join(root, 'package'))) return 'files-missing';
  return existsSync(join(root, 'data-scope')) &&
    existsSync(join(pluginsDir, '.data', key, selected.dataScope))
    ? 'whole'
    : 'data-missing';
}

function directory(path: string): void {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new PluginIncarnationError('unsafe-pointer');
}

/** Only the host's exact incarnation layout is a supported directory pointer.
 * Capturing this physical root never grants permission to delete it. */
export function resolveInstalledPluginRoot(
  pluginsDir: string,
  pluginId: string,
): InstalledPluginRoot | null {
  if (!isCanonicalPluginId(pluginId))
    throw new PluginIncarnationError('unsafe-pointer');
  let parent: string;
  try {
    parent = canonicalPath(pluginsDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const alias = selectionAlias(parent, pluginId);
  if (dirname(alias) !== parent && existsSync(dirname(alias)))
    directory(dirname(alias));
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(alias);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      if (dirname(alias) !== parent && process.platform !== 'win32') {
        const legacy = join(parent, pluginId);
        if (existsSync(legacy)) {
          directory(legacy);
          return Object.freeze({
            kind: 'legacy',
            packageRoot: legacy,
            generation: null,
            dataRoot: null,
            dataScope: null,
          });
        }
      }
      return null;
    }
    throw error;
  }
  if (!stat.isSymbolicLink()) {
    if (!stat.isDirectory()) throw new PluginIncarnationError('unsafe-pointer');
    return Object.freeze({
      kind: 'legacy',
      packageRoot: alias,
      generation: null,
      dataRoot: null,
      dataScope: null,
    });
  }
  const target = readlinkSync(alias);
  const physical = canonicalPath(alias);
  const parts = relative(parent, physical).split(sep);
  if (
    parts.length !== 4 ||
    parts[0] !== '.generations' ||
    parts[1] !== localPluginStorageKey(pluginId) ||
    !UUID.test(parts[2]!) ||
    parts[3] !== 'package'
  )
    throw new PluginIncarnationError('unsafe-pointer');
  const captured = resolvePluginMaterialization(parent, pluginId, parts[2]!);
  if (
    captured.packageRoot !== physical ||
    readlinkSync(alias) !== target ||
    canonicalPath(alias) !== physical
  )
    throw new PluginIncarnationError('unsafe-pointer');
  return captured;
}

export function pluginIncarnationIsCurrent(
  pluginsDir: string,
  pluginId: string,
  captured: InstalledPluginRoot,
): boolean {
  try {
    const current = resolveInstalledPluginRoot(pluginsDir, pluginId);
    return (
      current?.kind === captured.kind &&
      current.packageRoot === captured.packageRoot &&
      current.generation === captured.generation &&
      current.dataScope === captured.dataScope
    );
  } catch {
    return false;
  }
}

/** Caller owns the existing publication/content lock. No old physical tree is
 * ever renamed, copied, traversed for deletion, or reclaimed here. */
export function preparePluginIncarnation(
  pluginsDir: string,
  pluginId: string,
  source: string,
  dataScope: string,
) {
  const prior = resolveInstalledPluginRoot(pluginsDir, pluginId);
  if (prior?.kind === 'legacy')
    throw new PluginIncarnationError('migration-required');
  const parent = canonicalPath(pluginsDir);
  for (const path of [
    join(parent, '.generations'),
    join(parent, '.generations', localPluginStorageKey(pluginId)),
  ]) {
    if (!existsSync(path)) mkdirSync(path, { mode: 0o700 });
    directory(path);
  }
  const generation = randomUUID();
  const root = join(
    parent,
    '.generations',
    localPluginStorageKey(pluginId),
    generation,
  );
  mkdirSync(root, { mode: 0o700 });
  const packageRoot = join(root, 'package');
  if (!UUID.test(dataScope)) throw new PluginIncarnationError('unsafe-pointer');
  const dataRoot = join(
    parent,
    '.data',
    localPluginStorageKey(pluginId),
    dataScope,
  );
  for (const path of [
    join(parent, '.data'),
    join(parent, '.data', localPluginStorageKey(pluginId)),
    dataRoot,
  ])
    directory(path);
  writeFileSync(join(root, 'data-scope'), dataScope, {
    mode: 0o600,
    flag: 'wx',
  });
  cpSync(source, packageRoot, { recursive: true, verbatimSymlinks: true });
  const captured: InstalledPluginRoot = Object.freeze({
    kind: 'incarnation',
    packageRoot,
    generation,
    dataRoot,
    dataScope,
  });
  return { prior, captured };
}

/** Replaces only the canonical pointer. Windows junction replacement may
 * require a gap; callers keep admission fenced throughout, and absence fails
 * closed. A failed publication never authorizes deletion of either target. */
export function publishPluginIncarnation(
  pluginsDir: string,
  pluginId: string,
  target: InstalledPluginRoot | null,
): void {
  const parent = canonicalPath(pluginsDir);
  const current = resolveInstalledPluginRoot(parent, pluginId);
  if (current?.kind === 'legacy' || (target && target.kind !== 'incarnation'))
    throw new PluginIncarnationError('migration-required');
  const alias = selectionAlias(parent, pluginId);
  if (!target) {
    if (current) unlinkSync(alias);
    return;
  }
  // Validate the target and every no-follow code/data ancestor before
  // preparing a pointer. The pointer never grants data deletion authority.
  const expected = join(
    parent,
    '.generations',
    localPluginStorageKey(pluginId),
    target.generation!,
    'package',
  );
  if (
    resolve(target.packageRoot) !== expected ||
    !UUID.test(target.generation ?? '') ||
    !UUID.test(target.dataScope ?? '') ||
    target.dataRoot !==
      join(parent, '.data', localPluginStorageKey(pluginId), target.dataScope!)
  )
    throw new PluginIncarnationError('unsafe-pointer');
  for (const path of [
    join(parent, '.generations'),
    join(parent, '.generations', localPluginStorageKey(pluginId)),
    join(
      parent,
      '.generations',
      localPluginStorageKey(pluginId),
      target.generation!,
    ),
    expected,
    join(parent, '.data'),
    join(parent, '.data', localPluginStorageKey(pluginId)),
    target.dataRoot!,
  ])
    directory(path);
  const aliasDirectory = dirname(alias);
  if (!existsSync(aliasDirectory)) mkdirSync(aliasDirectory, { mode: 0o700 });
  directory(aliasDirectory);
  const temporary = join(aliasDirectory, `.pointer-${randomUUID()}`);
  symlinkSync(
    expected,
    temporary,
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  let failure: unknown;
  try {
    if (process.platform === 'win32' && current) unlinkSync(alias);
    renameSync(temporary, alias);
  } catch (error) {
    failure = error;
  }
  try {
    unlinkSync(temporary);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      failure = failure
        ? new AggregateError(
            [failure, error],
            'Plugin pointer publication and cleanup failed',
          )
        : error;
  }
  if (failure) throw failure;
}

/** Local data-scope allocation; existing contents are never rewritten or copied. */
export function prepareLocalPluginDataScope(
  pluginsDir: string,
  pluginId: string,
  previous: string | null,
  choice: 'preserve' | 'retain-and-reset',
): string {
  if (
    !isCanonicalPluginId(pluginId) ||
    (previous !== null && !UUID.test(previous))
  )
    throw new PluginIncarnationError('unsafe-pointer');
  const parent = canonicalPath(pluginsDir);
  for (const path of [
    join(parent, '.data'),
    join(parent, '.data', localPluginStorageKey(pluginId)),
  ]) {
    if (!existsSync(path)) mkdirSync(path, { mode: 0o700 });
    directory(path);
  }
  if (choice === 'preserve' && previous) {
    directory(join(parent, '.data', localPluginStorageKey(pluginId), previous));
    return previous;
  }
  const scope = randomUUID();
  mkdirSync(join(parent, '.data', localPluginStorageKey(pluginId), scope), {
    mode: 0o700,
  });
  return scope;
}

/**
 * Gives a selected plugin whose files somebody deleted an empty place again,
 * so that it can be removed or replaced like one whose `plugin.json` is
 * damaged. Station's own record names the place; no code comes back, and what
 * still exists is not touched. Call it for a removal or an install only.
 */
export function restoreMissingPluginPlace(
  pluginsDir: string,
  pluginId: string,
  selected: { generation: string; dataScope: string },
): void {
  const { generation, dataScope } = selected;
  if (!UUID.test(generation) || !UUID.test(dataScope))
    throw new PluginIncarnationError('unsafe-pointer');
  if (!existsSync(pluginsDir)) mkdirSync(pluginsDir, { mode: 0o700 });
  const parent = canonicalPath(pluginsDir);
  const key = localPluginStorageKey(pluginId);
  const root = join(parent, '.generations', key, generation);
  // Station can be cut off here as well: every piece is checked by itself, so
  // the next attempt adds what is missing, and the package folder comes last.
  // A package folder that is there is left as it is: damage is not absence.
  for (const path of [
    join(parent, '.generations'),
    join(parent, '.generations', key),
    root,
    join(parent, '.data'),
    join(parent, '.data', key),
    join(parent, '.data', key, dataScope),
  ]) {
    if (!lstatSync(path, { throwIfNoEntry: false }))
      mkdirSync(path, { mode: 0o700 });
    directory(path);
  }
  const scopeFile = join(root, 'data-scope');
  if (!lstatSync(scopeFile, { throwIfNoEntry: false })) {
    // Whole or not at all.
    const complete = join(root, `.data-scope-${randomUUID()}`);
    writeFileSync(complete, dataScope, { mode: 0o600, flag: 'wx' });
    renameSync(complete, scopeFile);
  }
  const packageRoot = join(root, 'package');
  if (!lstatSync(packageRoot, { throwIfNoEntry: false }))
    mkdirSync(packageRoot, { mode: 0o700 });
  const alias = selectionAlias(parent, pluginId);
  const pointer = lstatSync(alias, { throwIfNoEntry: false });
  if (!pointer)
    publishPluginIncarnation(
      parent,
      pluginId,
      resolvePluginMaterialization(parent, pluginId, generation),
    );
}

export function resolvePluginMaterialization(
  pluginsDir: string,
  pluginId: string,
  generation: string,
): InstalledPluginRoot {
  if (!isCanonicalPluginId(pluginId) || !UUID.test(generation))
    throw new PluginIncarnationError('unsafe-pointer');
  const parent = canonicalPath(pluginsDir);
  let path = parent;
  for (const part of [
    '.generations',
    localPluginStorageKey(pluginId),
    generation,
    'package',
  ]) {
    path = join(path, part);
    directory(path);
  }
  const dataIdentityFile = join(
    parent,
    '.generations',
    localPluginStorageKey(pluginId),
    generation,
    'data-scope',
  );
  const dataIdentityStat = lstatSync(dataIdentityFile);
  if (
    !dataIdentityStat.isFile() ||
    dataIdentityStat.isSymbolicLink() ||
    dataIdentityStat.size !== 36
  )
    throw new PluginIncarnationError('unsafe-pointer');
  const dataScope = readFileSync(dataIdentityFile, 'utf8');
  if (!UUID.test(dataScope)) throw new PluginIncarnationError('unsafe-pointer');
  const dataRoot = join(
    parent,
    '.data',
    localPluginStorageKey(pluginId),
    dataScope,
  );
  for (const path of [
    join(parent, '.data'),
    join(parent, '.data', localPluginStorageKey(pluginId)),
    dataRoot,
  ])
    directory(path);
  return Object.freeze({
    kind: 'incarnation',
    packageRoot: join(
      parent,
      '.generations',
      localPluginStorageKey(pluginId),
      generation,
      'package',
    ),
    generation,
    dataRoot,
    dataScope,
  });
}
