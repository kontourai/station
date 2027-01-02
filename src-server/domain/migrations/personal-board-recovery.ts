// SUNSET(#7162): remove the upgrade scan once the prelaunch homes have cut over.
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  type LayoutConfig,
  layoutOwner,
} from '@kontourai/station-contracts/layout';
import { fsyncDirectorySync } from '@kontourai/station-shared/fs-windows-compat';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { createPrivateDirectorySync } from '@kontourai/station-shared/station-home-folder';
import { layoutReferencedPluginIds } from '../../services/layouts/layout-pane-reference.js';
import { isRecord } from '../../utils/is-record.js';
import { readTextFileBounded, writeJsonFile } from '../file-storage-helpers.js';
import { parseLayoutConfig } from '../file-storage-schemas.js';
import { layoutOwnerDirectory } from '../layout-owner-storage.js';
import { assertSafeLayoutPathSegment } from '../storage-adapter.js';

const limit = 2 * 1024 * 1024;
const digest = (bytes: string) =>
  createHash('sha256').update(bytes).digest('hex');

function directory(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory()) throw new Error('Expected a Layout directory');
  return true;
}

function privateDirectory(path: string) {
  if (!directory(path)) createPrivateDirectorySync(path, { forKeys: true });
  const stat = lstatSync(path);
  if (
    !stat.isDirectory() ||
    (process.platform !== 'win32' &&
      (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0))
  )
    throw new Error('Recovery directory is not private');
  if (process.platform === 'win32')
    createPrivateDirectorySync(path, { forKeys: true, mayExist: true });
}

function read(path: string, maxBytes: number) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1)
    throw new Error('Expected a regular Layout file');
  return readTextFileBounded(path, maxBytes, 'Layout');
}

function* layoutDirectories(home: string) {
  for (const scope of ['principal', 'project'] as const) {
    const root =
      scope === 'principal' ? join(home, 'layouts') : join(home, 'projects');
    if (!directory(root)) continue;
    const owners = scope === 'principal' ? join(root, 'personal') : root;
    if (!directory(owners)) continue;
    for (const entry of readdirSync(owners, { withFileTypes: true }).sort(
      (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    )) {
      if (entry.isSymbolicLink()) throw new Error('Linked Layout owner');
      if (!entry.isDirectory()) continue;
      const path =
        scope === 'principal'
          ? join(owners, entry.name)
          : join(owners, entry.name, 'layouts');
      if (directory(path)) yield { scope, path };
    }
  }
}

function inventory(home: string) {
  const counts = {
    notes: 0,
    links: 0,
    filters: 0,
    unknownSections: 0,
    layouts: 0,
    subjects: 0,
    pluginReferences: 0,
    tabs: 0,
    saved: 0,
    drafts: 0,
    draftOnly: 0,
  };
  const owners = new Map<string, typeof counts & { scope: string }>();
  const records: Source[] = [];
  for (const { scope, path } of layoutDirectories(home)) {
    const totals = { scope, ...counts };
    const identities = new Set<string>();
    let key = '';
    for (const file of readdirSync(path).sort()) {
      if (!file.endsWith('.json')) continue;
      const source = join(path, file);
      const bytes = read(source, limit);
      const layout = parseLayoutConfig(JSON.parse(bytes));
      const owner = layoutOwner(layout);
      assertSafeLayoutPathSegment('layout slug', layout.slug);
      if (owner.kind === 'project')
        assertSafeLayoutPathSegment('project slug', owner.projectSlug);
      if (
        owner.kind !== scope ||
        layoutOwnerDirectory(home, owner) !== path ||
        file !== `${layout.slug}.json`
      )
        throw new Error('Layout owner or address mismatch');
      if (identities.has(layout.id))
        throw new Error('Ambiguous Layout identity');
      identities.add(layout.id);
      key =
        owner.kind === 'principal'
          ? digest(owner.principal.id)
          : digest(`project:${owner.projectSlug}`);
      totals.layouts++;
      if (layout.subject) totals.subjects++;
      const { dashboard, dashboardProposal, tabs } = layout.config;
      totals.pluginReferences +=
        layoutReferencedPluginIds(layout).pluginIds.length;
      for (const definition of [dashboard, dashboardProposal]) {
        if (definition === undefined) continue;
        const sections = isRecord(definition) ? definition.sections : undefined;
        if (!Array.isArray(sections)) {
          totals.unknownSections++;
          continue;
        }
        for (const section of sections) {
          if (section?.kind === 'note') totals.notes++;
          if (section?.kind === 'links' && Array.isArray(section.links))
            totals.links += section.links.length;
          if (section?.projectSlug !== undefined) totals.filters++;
        }
      }
      if (Array.isArray(tabs)) totals.tabs += tabs.length;
      if (dashboard !== undefined) totals.saved++;
      if (dashboardProposal !== undefined) {
        totals.drafts++;
        if (dashboard === undefined) totals.draftOnly++;
      }
      if (
        owner.kind === 'principal' &&
        (dashboard !== undefined || dashboardProposal !== undefined)
      ) {
        records.push({
          source,
          owner: key,
          id: digest(layout.id),
          revision: digest(bytes),
        });
      }
    }
    if (totals.layouts) owners.set(key, totals);
  }
  return { owners: Object.fromEntries(owners), records };
}

interface Source {
  source: string;
  owner: string;
  id: string;
  revision: string;
}

function copyPath(root: string, record: Source) {
  const folder = join(root, record.owner);
  privateDirectory(folder);
  return join(folder, `${record.id}.${record.revision}.json`);
}

// The JSON publisher can leave a partial file if the process dies before
// rename. The source lock excludes a live publisher for this exact revision.
function discardInterruptedWrites(
  folder: string,
  id: string,
  revision: string,
) {
  const prefix = `${id}.${revision}.json.`;
  for (const name of readdirSync(folder)) {
    if (
      !name.startsWith(prefix) ||
      !/^\d+\.[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.tmp$/.test(
        name.slice(prefix.length),
      )
    )
      continue;
    const path = join(folder, name);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1)
      throw new Error('Unexpected recovery temporary file');
    unlinkSync(path);
    fsyncDirectorySync(folder);
  }
}

/** Called under the source lock before replacement or removal. A dismissed
 * proposal, changed note or deleted Layout must not survive in this snapshot. */
export function forgetPersonalBoardSnapshot(
  home: string,
  layout: LayoutConfig,
) {
  const owner = layoutOwner(layout);
  if (
    owner.kind !== 'principal' ||
    (layout.config.dashboard === undefined &&
      layout.config.dashboardProposal === undefined)
  )
    return;
  const layouts = join(home, 'layouts');
  const root = join(layouts, 'personal-board-recovery');
  const folder = join(root, digest(owner.principal.id));
  if (!directory(layouts) || !directory(root) || !directory(folder)) return;
  privateDirectory(root);
  privateDirectory(folder);
  const prefix = digest(layout.id);
  const source = join(layoutOwnerDirectory(home, owner), `${layout.slug}.json`);
  discardInterruptedWrites(folder, prefix, digest(read(source, limit)));
  for (const name of readdirSync(folder)) {
    if (
      !name.startsWith(`${prefix}.`) ||
      !/^[a-f0-9]{64}\.[a-f0-9]{64}\.json$/.test(name)
    )
      continue;
    const path = join(folder, name);
    const { bytes } = JSON.parse(read(path, limit * 3));
    const original = parseLayoutConfig(JSON.parse(bytes));
    const originalOwner = layoutOwner(original);
    if (
      originalOwner.kind !== 'principal' ||
      originalOwner.principal.id !== owner.principal.id ||
      original.slug !== layout.slug ||
      original.id !== layout.id ||
      name !== `${prefix}.${digest(bytes)}.json`
    )
      throw new Error('Recovery copy identity mismatch');
    unlinkSync(path);
    fsyncDirectorySync(folder);
  }
}

function current(record: Source) {
  const bytes = read(record.source, limit);
  if (digest(bytes) !== record.revision) throw new Error('Layout changed');
  return bytes;
}

async function stage(root: string, record: Source) {
  const path = copyPath(root, record);
  const bytes = current(record);
  discardInterruptedWrites(
    join(root, record.owner),
    record.id,
    record.revision,
  );
  // Preserve the original JSON text, including extension fields and whitespace.
  if (!lstatSync(path, { throwIfNoEntry: false })) {
    await writeJsonFile(
      path,
      { bytes },
      {
        expectedFingerprint: null,
        maxBytes: limit * 3,
        assertCurrent: () => {
          current(record);
        },
      },
    );
  }
  if (JSON.parse(read(path, limit * 3)).bytes !== bytes)
    throw new Error('Recovery copy differs from source');
}

/**
 * One snapshot before withdrawal. The live Layout stays authoritative. An
 * interruption leaves the plan and any verified copies for the next boot.
 * Never report a parser error, path, owner or record body in startup logs.
 */
export async function stagePersonalBoardRecovery(home: string) {
  const layouts = join(home, 'layouts');
  const root = join(layouts, 'personal-board-recovery');
  const complete = join(root, 'complete.json');
  try {
    if (directory(layouts) && directory(root)) {
      privateDirectory(root);
      if (lstatSync(complete, { throwIfNoEntry: false })) {
        const receipt = JSON.parse(read(complete, 1024));
        if (
          receipt.version !== 1 ||
          receipt.inventory !==
            digest(read(join(root, 'inventory.json'), limit))
        )
          return 'refused';
        return 'complete';
      }
    }
    const { owners, records } = inventory(home);
    if (Object.keys(owners).length === 0 && !directory(root)) return 'empty';
    privateDirectory(root);
    const plan = join(root, 'inventory.json');
    const manifest = {
      owners,
      records: records.map(({ owner, id, revision }) => ({
        owner,
        id,
        revision,
      })),
    };
    if (!lstatSync(plan, { throwIfNoEntry: false }))
      await writeJsonFile(plan, manifest, {
        expectedFingerprint: null,
        maxBytes: limit,
      });
    const staged = read(plan, limit);
    if (!isDeepStrictEqual(JSON.parse(staged), manifest)) return 'refused';
    for (const record of records) {
      const release = await acquireFileMutationLockAsync(
        `${record.source}.mutation`,
      );
      try {
        await stage(root, record);
      } finally {
        await release();
      }
    }
    await writeJsonFile(
      complete,
      { version: 1, inventory: digest(staged) },
      {
        expectedFingerprint: null,
        assertCurrent: () => {
          if (read(plan, limit) !== staged)
            throw new Error('Inventory changed');
          for (const record of records) {
            const copy = copyPath(root, record);
            if (JSON.parse(read(copy, limit * 3)).bytes !== current(record))
              throw new Error('Recovery copy changed');
          }
        },
      },
    );
    return 'complete';
  } catch {
    return 'refused';
  }
}
