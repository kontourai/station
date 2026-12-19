import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import {
  createMarkdownFolderDescriptor,
  markdownFolderIdentity,
} from '../../../knowledge-store/adapters/markdown-folder.js';
import { KnowledgeStoreProvider } from '../../../knowledge-store/knowledge-store-provider.js';
import { localRecall, rankLocalRecords } from '../local-recall.js';
import * as postings from '../recall-postings.js';

const temp = trackTempDirs();

async function folderSource() {
  const home = temp('recall-home-');
  const folder = temp('recall-vault-');
  const provider = new KnowledgeStoreProvider(new FileStorageAdapter(home));
  provider.registerAdapter(createMarkdownFolderDescriptor(home, () => true));
  for (let i = 0; i < 66; i++)
    writeFileSync(join(folder, `${i}.md`), `Journal entry ${i}`);
  const root = await provider.createRoot({
    scope: { kind: 'personal' },
    adapterId: 'markdown-folder',
    storeRoot: folder,
    displayName: 'Notes',
    folderIdentity: await markdownFolderIdentity(folder),
  });
  return { folder, provider, root };
}

test('live recall uses postings only after an authorized read and sees same-sized edits, ignored files and disconnects', async () => {
  const { folder, provider, root } = await folderSource();
  const file = join(folder, '4.md');
  const search = (query: string) =>
    localRecall(provider, [root], query, 5, AbortSignal.timeout(10000));
  writeFileSync(file, 'Amber workshop');
  const lookups = vi.spyOn(postings, 'recallPostings');
  try {
    expect((await search('amber')).data).toMatchObject([
      { title: '4.md', excerpt: 'Amber workshop' },
    ]);
    expect((await search('workshop')).data).toHaveLength(1);
    expect(lookups).toHaveBeenCalledTimes(2);
    expect(lookups.mock.results.map((result) => typeof result.value)).toEqual([
      'function',
      'function',
    ]);
    writeFileSync(file, 'Coral workshop');
    expect((await search('amber')).data).toEqual([]);
    expect((await search('coral')).data).toMatchObject([
      { title: '4.md', excerpt: 'Coral workshop' },
    ]);
    writeFileSync(join(folder, '.gitignore'), '4.md\n');
    expect((await search('coral')).data).toEqual([]);
    await provider.removeRoot(root.id, root);
    expect(await search('journal')).toMatchObject({
      data: [],
      index: { skippedRoots: [root.id] },
    });
    expect(lookups).toHaveBeenCalledTimes(5);
  } finally {
    lookups.mockRestore();
  }
});

test('indexed hits, scores and citations agree with a direct multi-root scan, including metadata and eligibility changes', async () => {
  const { provider, root } = await folderSource();
  const adapter = await provider.adapterFor(root.id);
  const records = await adapter.listByType('raw');
  const batch = { rootId: root.id, adapter, records };
  const check = (query: string) => {
    const hits = rankLocalRecords([batch], query, 5);
    expect(hits).toEqual(
      rankLocalRecords(
        [batch, { ...batch, rootId: 'empty', records: [] }],
        query,
        5,
      ),
    );
    return hits;
  };
  const note = records[0];
  note.body = `${'Filler. '.repeat(100)}Escalate refund requests to Z\u00fcrich. OPS-45 v3.14.5 \u6771\u4eac\u99c5. Our gala relocated to \u0130stanbul.`;
  note.tags = ['Travel'];
  note.aliases = ['Red Team'];
  for (const q of [
    'refund escalation',
    'Z\u00fcrich',
    'OPS-45',
    'v3.14.5',
    '\u6771\u4eac',
    'Red Team',
    'travel',
    note.id,
    note.title,
    'efund request',
  ]) {
    expect(check(q)[0]?.recordId).toBe(note.id);
  }
  expect(check('refund escalation')[0].excerpt).toContain('Escalate refund');
  check('\u0130stanbul museum');
  note.tags = ['Invoices'];
  expect(check('travel')).toEqual([]);
  expect(check('invoices')[0].recordId).toBe(note.id);
  note.expires_at = '2020-01-01T00:00:00Z';
  expect(check('invoices')).toEqual([]);
  delete note.expires_at;
  note.created_at = '2020-01-01T00:00:00Z';
  note.ttl_seconds = 1;
  expect(check('invoices')).toEqual([]);
  note.expires_at = '2999-01-01T00:00:00Z';
  expect(check('invoices')[0].recordId).toBe(note.id);
  note.status = 'retired';
  expect(check('refund escalation')).toEqual([]);
});

test('a small result limit preserves citation ties, repeated stems and passage order from the full scan', async () => {
  const { provider, root } = await folderSource();
  const adapter = await provider.adapterFor(root.id);
  const records = (await adapter.listByType('raw')).reverse();
  for (const note of records) {
    note.body = `${'Filler. '.repeat(80)}Deploys, DEPLOY, deployment. Rollback procedure.`;
  }
  records[0].links = [{ kind: 'cites', target_id: records[1].id }];
  records[records.length - 1].body = 'Rollback deployment';
  const batch = { rootId: root.id, adapter, records };
  const query = 'rollback deployment';
  const all = rankLocalRecords(
    [batch, { ...batch, rootId: 'empty', records: [] }],
    query,
    records.length,
  );
  expect(all).toHaveLength(records.length);
  expect(all[0].recordId).toBe(records[records.length - 1].id);
  expect(all[1].recordId).toBe(records[1].id);
  expect(all[1].excerpt).toContain('Deploys, DEPLOY, deployment. Rollback');
  for (const limit of [1, 5, 16, 17])
    expect(rankLocalRecords([batch], query, limit)).toEqual(
      all.slice(0, limit),
    );
});

test('a partial word index still searches the last note and restarts on a same-size edit', async () => {
  const { provider, root } = await folderSource();
  const adapter = await provider.adapterFor(root.id);
  const records = await adapter.listByType('raw');
  // Cross the half-million character build budget before the final note.
  for (const record of records) record.body = 'padding '.repeat(1100);
  const last = records.length - 1;
  records[0].body = 'Amber workshop';
  records[last].body = 'Coral workshop';
  const batch = { rootId: root.id, adapter, records };
  const search = (query: string) => rankLocalRecords([batch], query, 5);
  const lookups = vi.spyOn(postings, 'recallPostings');
  try {
    const expected = [
      { recordId: records[last].id, excerpt: 'Coral workshop' },
    ];
    expect(search('coral')).toMatchObject(expected);
    const partial = lookups.mock.results[0].value;
    expect(partial(0)).toBeDefined();
    expect(partial(last)).toBeUndefined();
    records[0].body = 'Ivory workshop';
    expect(search('amber')).toEqual([]);
    expect(search('coral')).toMatchObject(expected);
    const complete = lookups.mock.results[2].value;
    expect(complete(last)?.literal).toBe(0);
    expect(search('ivory')).toMatchObject([{ recordId: records[0].id }]);
  } finally {
    lookups.mockRestore();
  }
});
