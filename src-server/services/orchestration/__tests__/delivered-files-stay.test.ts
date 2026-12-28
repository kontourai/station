import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createNativeOutputDeclarationOperation } from '../../../runtime/native-output-declaration.js';
import { createNativeOutputGrantAuthority } from '../../../runtime/native-output-turn-grant.js';
import { EventStore } from '../event-store.js';
import { filesNamedInChats } from '../files-named-in-chats.js';
import { createSessionOutputsModule } from '../session-outputs-module.js';

const AT = '2026-12-28T10:00:00.000Z';
const REPORT = 'The third quarter was good.\n';
const makeTempDir = trackTempDirs();
let parent: string;
let store: EventStore;

const reopen = () => {
  store?.close();
  store = new EventStore(join(parent, 'orchestration.sqlite'));
};
beforeEach(() => {
  parent = realpathSync(makeTempDir('station-delivered-files-'));
  reopen();
});
afterEach(() => {
  store.close();
  vi.unstubAllEnvs();
});

const digestOf = (text: string) =>
  createHash('sha256').update(text).digest('hex');
const folderOf = (threadId: string) => join(parent, 'folders', threadId);
const reportOf = (threadId: string) =>
  join(folderOf(threadId), 'out', 'report.txt');

/** An agent writes a file and hands it over; then its turn ends. */
async function deliver(
  threadId: string,
  {
    text = REPORT,
    keeps = true,
    userId = 'robin',
    name = 'report.txt',
    mediaType = 'text/plain' as string | undefined,
  } = {},
) {
  const cwd = folderOf(threadId);
  mkdirSync(join(cwd, 'out'), { recursive: true });
  writeFileSync(join(cwd, 'out', name), text);
  store.upsertSession({
    provider: 'station-agent',
    threadId,
    status: 'ready',
    cwd,
    createdAt: AT,
    updatedAt: AT,
  });
  store.appendEvent({
    eventId: `started-${threadId}`,
    provider: 'station-agent',
    threadId,
    createdAt: AT,
    method: 'session.started',
    metadata: { userId },
  } as unknown as CanonicalRuntimeEvent);
  const authority = createNativeOutputGrantAuthority();
  const grant = authority.issue(
    {
      threadId,
      turnId: 'turn-1',
      adapterId: 'station-agent',
      principal: { ...humanPrincipal('test', userId, userId) },
      configurationLease: { revision: 1 },
      workspaceRoot: cwd,
    },
    { isCurrent: () => true },
  )!;
  const operation = createNativeOutputDeclarationOperation({
    authority,
    workspaceForCall: (facts) => facts.workspaceRoot,
    ...(keeps ? { keepFile: (bytes) => store.storeDeliveredFile(bytes) } : {}),
  });
  await operation.declare(authority.bindNativeCall(grant, 'call-1')!, {
    file: { path: `out/${name}`, ...(mediaType ? { mediaType } : {}) },
  });
  const eventId = `delivered-${threadId}`;
  const admissions = operation.takeTerminalAdmissions(
    threadId,
    'turn-1',
    eventId,
  );
  expect(admissions).toHaveLength(1);
  store.appendEvent(
    {
      eventId,
      provider: 'station-agent',
      threadId,
      turnId: 'turn-1',
      createdAt: AT,
      method: 'turn.completed',
      finishReason: 'stop',
    } as CanonicalRuntimeEvent,
    admissions,
  );
}

const inspect = (threadId: string, userId = 'robin') =>
  createSessionOutputsModule({
    eventStore: store,
    canReadSession: (id, authority) =>
      store.findSessionOwnerUserId(id) === authority.userId,
    workspaceForSession: folderOf,
  }).inspect({
    sessionId: threadId,
    eventId: `delivered-${threadId}`,
    authority: sessionReadAuthorityFromRequest(userId, undefined, undefined),
    current: () => true,
  });

test('a delivered file can be read when its folder is gone, also after a restart', async () => {
  await deliver('a');
  await expect(inspect('a')).resolves.toMatchObject({
    status: 'found',
    inspection: { kind: 'text', text: REPORT, folderFile: 'same' },
  });
  rmSync(folderOf('a'), { recursive: true });
  reopen();
  await expect(inspect('a')).resolves.toMatchObject({
    status: 'found',
    inspection: {
      kind: 'text',
      text: REPORT,
      folderFile: 'gone',
      keptRef: `sha256-${digestOf(REPORT)}`,
    },
  });
});

test.each([
  ['changed', () => writeFileSync(reportOf('a'), 'Something else.\n')],
  ['gone', () => rmSync(reportOf('a'))],
])(
  'the delivered version stays when the file is %s',
  async (folderFile, act) => {
    await deliver('a');
    act();
    await expect(inspect('a')).resolves.toMatchObject({
      inspection: { text: REPORT, folderFile },
    });
  },
);

test.each(['page.html', 'page.htm', 'drawing.svg'])(
  'the source of %s is not shown as text, also when no type was named',
  async (name) => {
    await deliver('a', { name, mediaType: undefined, text: '<p>Hello</p>' });
    await expect(inspect('a')).resolves.toMatchObject({
      inspection: { kind: 'metadata', folderFile: 'same' },
    });
  },
);

test('a chat that went to the archive still has its file', async () => {
  await deliver('a');
  const later = Date.now() + 60 * 86_400_000;
  const { moved } = store.runConversationRetention({
    days: 30,
    now: later,
    runtimeBlocked: () => false,
  });
  expect(moved).toHaveLength(1);
  store.removeUnusedAttachments(later);
  rmSync(folderOf('a'), { recursive: true });
  expect(
    store.listDeclaredOutputDescriptors({ threadId: 'a', limit: 5 }).rows,
  ).toHaveLength(1);
  await expect(inspect('a')).resolves.toMatchObject({
    inspection: { text: REPORT, folderFile: 'gone' },
  });
});

test('the content goes with the last chat that has it', async () => {
  await deliver('a');
  await deliver('b');
  const ref = `sha256-${digestOf(REPORT)}`;
  store.deleteThread('a');
  expect(store.readAttachmentBlob(ref)?.toString()).toBe(REPORT);
  expect(store.readDeliveredFile('a', digestOf(REPORT))).toBeUndefined();
  store.deleteThread('b');
  expect(store.readAttachmentBlob(ref)).toBeUndefined();
});

test('having the same content in a chat of one’s own opens nobody else’s', async () => {
  await deliver('a', { userId: 'robin' });
  await deliver('b', { userId: 'sam' });
  await expect(inspect('b', 'sam')).resolves.toMatchObject({ status: 'found' });
  await expect(inspect('a', 'sam')).resolves.toEqual({ status: 'not-found' });
  const ref = `sha256-${digestOf(REPORT)}`;
  expect(store.listAttachmentCandidateThreads(ref, 'sam')).toEqual(['b']);
});

test('a content sum alone, without the file, ties nothing to a chat', async () => {
  await deliver('a');
  // As an event from elsewhere would name it: nobody here read the file.
  await deliver('b', { keeps: false });
  expect(store.readDeliveredFile('b', digestOf(REPORT))).toBeUndefined();
  rmSync(folderOf('b'), { recursive: true });
  await expect(inspect('b')).resolves.toEqual({
    status: 'unavailable',
    folderGone: true,
  });
});

test('without room the file is delivered all the same, and its folder has to stay', async () => {
  vi.stubEnv('STATION_ATTACHMENT_MAX_BYTES', '4');
  reopen();
  await deliver('a');
  await expect(inspect('a')).resolves.toMatchObject({
    inspection: { text: REPORT, folderFile: 'same' },
  });
  expect(filesNamedInChats(store, folderOf('a')).kept.size).toBe(0);
});

test('a copy that goes after some days lets no folder go', async () => {
  vi.stubEnv('STATION_ATTACHMENT_RETENTION_DAYS', '30');
  reopen();
  await deliver('a');
  expect(store.readDeliveredFile('a', digestOf(REPORT))?.toString()).toBe(
    REPORT,
  );
  const { names, kept } = filesNamedInChats(store, folderOf('a'));
  expect(names).toContain('out/report.txt');
  expect(kept.size).toBe(0);
});

test('the clean-up counts what a chat has, and first keeps what was delivered before', async () => {
  await deliver('a', { keeps: false });
  expect(store.readDeliveredFile('a', digestOf(REPORT))).toBeUndefined();
  const { names, kept } = filesNamedInChats(store, folderOf('a'));
  expect(names).toContain('out/report.txt');
  expect([...kept]).toEqual([digestOf(REPORT)]);
  rmSync(folderOf('a'), { recursive: true });
  await expect(inspect('a')).resolves.toMatchObject({
    inspection: { text: REPORT, folderFile: 'gone' },
  });
});

test('a file changed since its delivery is not taken for the delivered one', async () => {
  await deliver('a', { keeps: false });
  writeFileSync(reportOf('a'), REPORT.replace('good', 'fine'));
  expect(filesNamedInChats(store, folderOf('a')).kept.size).toBe(0);
});
