import {
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { KnowledgeStoreProvider } from '../../knowledge-store-provider.js';
import {
  createMarkdownFolderDescriptor,
  markdownFolderIdentity,
} from '../markdown-folder.js';

const temp = trackTempDirs();

async function createTempVault() {
  const home = temp('folder-host-');
  const parent = temp('folder-vault-');
  const path = join(parent, 'Notes');
  mkdirSync(path);
  let enabled = true;
  const open = () => {
    const provider = new KnowledgeStoreProvider(new FileStorageAdapter(home));
    provider.registerAdapter(
      createMarkdownFolderDescriptor(home, () => enabled),
    );
    return provider;
  };
  const provider = open();
  const root = await provider.createRoot({
    scope: { kind: 'personal' },
    adapterId: 'markdown-folder',
    storeRoot: path,
    displayName: 'Notes',
    folderIdentity: await markdownFolderIdentity(path),
  });
  return {
    home,
    parent,
    path,
    root,
    open,
    provider,
    disable: () => {
      enabled = false;
    },
  };
}

test('a live note stays read only across restart, edits, an ignored path and a replacement directory', async () => {
  const { path, root, parent, provider, open } = await createTempVault();
  const file = join(path, 'Rules.md');
  const original = '# Policy\r\nUse an editor.\r\n';
  writeFileSync(file, original);
  const adapter = await provider.adapterFor(root.id);
  const [record] = await adapter.listByType('raw');
  expect(record).toMatchObject({ title: 'Rules.md', body: original });
  await expect(
    adapter.create({ ...record, title: 'Overwrite' }),
  ).rejects.toMatchObject({ code: 'READ_ONLY' });
  await expect(
    adapter.update(
      record.id,
      { body: 'Changed' },
      { agent: 'test', note: 'test' },
    ),
  ).rejects.toMatchObject({ code: 'READ_ONLY' });
  expect(readdirSync(path)).toEqual(['Rules.md']);
  expect(readFileSync(file, 'utf8')).toBe(original);
  const restarted = await open().adapterFor(root.id);
  writeFileSync(file, 'Changed on disk');
  expect(await restarted.get(record.id)).toMatchObject({
    body: 'Changed on disk',
  });
  writeFileSync(join(path, '.gitignore'), 'Rules.md\n');
  expect(await restarted.get(record.id)).toBeNull();
  renameSync(path, join(parent, 'Previous'));
  mkdirSync(path);
  writeFileSync(file, 'Unrelated');
  await expect(restarted.get(record.id)).rejects.toThrow(/changed/);
  await expect(
    (await open().adapterFor(root.id)).listByType('raw'),
  ).rejects.toThrow(/changed/);
});

test('repeated batches see same-size edits, removals and new ignore rules without sharing mutable records', async () => {
  const { path, provider, root } = await createTempVault();
  const file = join(path, 'current.md');
  const removed = join(path, 'removed.md');
  const pinnedTime = new Date('2022-01-01T00:00:00Z');
  writeFileSync(file, 'old');
  utimesSync(file, pinnedTime, pinnedTime);
  writeFileSync(removed, 'removed');
  writeFileSync(join(path, 'hidden.md'), 'hidden');
  const adapter = await provider.adapterFor(root.id);
  const read = () => adapter.readRecordBatch!(100);
  const first = await read();
  expect(first.records).toHaveLength(3);
  first.records[0].body = 'mutated';
  expect((await read()).records[0].body).toBe('old');
  writeFileSync(file, 'new');
  utimesSync(file, pinnedTime, pinnedTime);
  unlinkSync(removed);
  writeFileSync(join(path, '.gitignore'), 'hidden.md\n');
  const current = await read();
  expect(current.records).toMatchObject([{ title: 'current.md', body: 'new' }]);
  expect(current.incomplete).toBe(false);
});

test('a bounded scan omits hidden, ignored, linked, oversized and invalid notes and reports partial coverage', async () => {
  const { home, parent, path, provider, root, disable } =
    await createTempVault();
  const outside = join(parent, 'secret.md');
  writeFileSync(outside, 'unrelated');
  mkdirSync(join(path, 'Public'));
  mkdirSync(join(path, '.obsidian'));
  writeFileSync(join(path, '.obsidian', 'private.md'), 'private');
  writeFileSync(join(path, 'Public', 'one.MD'), 'first');
  writeFileSync(join(path, 'two.markdown'), 'second');
  writeFileSync(join(path, 'skip.md'), 'ignored');
  writeFileSync(join(path, '.gitignore'), 'skip.md\n');
  writeFileSync(join(path, 'large.txt'), 'x'.repeat(65537));
  writeFileSync(join(path, 'invalid.md'), Buffer.from([0xff]));
  linkSync(outside, join(path, 'hard.md'));
  symlinkSync(home, join(path, 'linked'), 'junction');
  writeFileSync(join(home, 'private.md'), 'private');
  const adapter = await provider.adapterFor(root.id);
  expect(await adapter.readRecordBatch!(1)).toMatchObject({
    examined: 1,
    hasMore: true,
  });
  const batch = await adapter.readRecordBatch!(100);
  expect(batch.incomplete).toBe(true);
  expect(batch.records.map((r) => r.title).sort()).toEqual([
    'Public/one.MD',
    'two.markdown',
  ]);
  expect(await adapter.get('../secret.md')).toBeNull();
  await expect(adapter.listByType('raw')).rejects.toThrow(/incomplete/);
  await expect(
    adapter.readRecordBatch!(100, AbortSignal.abort()),
  ).rejects.toMatchObject({ name: 'AbortError' });
  disable();
  await expect(adapter.get(batch.records[0].id)).rejects.toThrow(/unavailable/);
  await expect(provider.adapterFor(root.id)).rejects.toThrow(/unavailable/);
});

test('a live batch stops at the byte budget and picks up edits on the next scan', async () => {
  const { path, provider, root } = await createTempVault();
  const full = 'x'.repeat(64 * 1024);
  for (let i = 0; i < 129; i++) writeFileSync(join(path, `note-${i}.md`), full);
  const adapter = await provider.adapterFor(root.id);
  const first = await adapter.readRecordBatch!(1000);
  expect(first.hasMore).toBe(true);
  expect(first.records).toHaveLength(128);
  expect(new Set(first.records.map((record) => record.id)).size).toBe(128);

  for (const record of first.records)
    writeFileSync(join(path, record.title), record.title);
  const updated = await adapter.readRecordBatch!(1000);
  expect(updated.hasMore).toBe(false);
  expect(updated.records).toHaveLength(129);
  expect(updated.records.slice(0, 128).map((record) => record.body)).toEqual(
    first.records.map((record) => record.title),
  );
});

test('validation requires a real notes folder outside Station data', async () => {
  const { home, parent, path, provider } = await createTempVault();
  const check = (target: string) =>
    provider.validateRootForAdapter('markdown-folder', target);
  writeFileSync(join(home, 'settings.md'), 'private');
  expect(await check(home)).toMatchObject({ ok: false });
  expect(await check(path)).toMatchObject({ ok: false });
  writeFileSync(join(path, 'binary.md'), Buffer.from([0xff]));
  expect(await check(path)).toMatchObject({ ok: false });
  writeFileSync(join(path, 'draft.txt'), 'hello');
  const alias = join(parent, 'alias');
  symlinkSync(path, alias, 'junction');
  expect(await check(alias)).toMatchObject({ ok: false });
  expect(await check(path)).toEqual({
    ok: true,
    folderIdentity: await markdownFolderIdentity(path),
  });
});
