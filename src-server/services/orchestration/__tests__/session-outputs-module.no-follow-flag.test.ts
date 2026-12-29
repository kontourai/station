import { createHash } from 'node:crypto';
import { rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';

// A system without O_NOFOLLOW (Windows), where opening follows a link. `swap`
// runs between the look at the path and the opening of it.
const { swap } = vi.hoisted(() => ({
  swap: { now: undefined as (() => void) | undefined },
}));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    constants: { ...actual.constants, O_NOFOLLOW: undefined },
  };
});
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: (...args: Parameters<typeof actual.open>) => {
      swap.now?.();
      return actual.open(...args);
    },
  };
});
const { createSessionOutputsModule } = await import(
  '../session-outputs-module.js'
);

const makeTempDir = trackTempDirs();
afterEach(() => {
  swap.now = undefined;
});

function delivered() {
  const root = makeTempDir('station-output-no-flag-');
  const outside = makeTempDir('station-output-outside-');
  const path = join(root, 'report.txt');
  // The same bytes on both sides: only the file's identity tells them apart.
  writeFileSync(path, 'ok');
  writeFileSync(join(outside, 'report.txt'), 'ok');
  const module = createSessionOutputsModule({
    eventStore: {
      // Older deliveries have no retained copy. Inspection must read the folder.
      readDeliveredFile: () => undefined,
      listDeclaredOutputDescriptors: vi.fn(),
      readSessionByThread: vi.fn(),
      issueDeclaredOutputCursor: vi.fn(),
      readDeclaredOutputCursor: vi.fn(),
      readDeclaredOutputDescriptor: () => ({
        declarationId: 'declaration-0',
        eventId: 'event-0',
        threadId: 'session-a',
        turnId: 'turn-a',
        toolCallId: 'call-0',
        declaredAt: '2026-08-26T00:00:00.000Z',
        sequence: 1,
        descriptor: {
          kind: 'workspace-file',
          relativePath: 'report.txt',
          digest: createHash('sha256').update('ok').digest('hex'),
          length: 2,
        },
      }),
    },
    canReadSession: () => true,
    workspaceForSession: () => root,
  });
  const inspect = () =>
    module.inspect({
      sessionId: 'session-a',
      eventId: 'event-0',
      authority: sessionReadAuthorityFromRequest('owner', undefined, undefined),
      current: () => true,
    });
  const linkOutside = () => {
    rmSync(path);
    symlinkSync(join(outside, 'report.txt'), path);
  };
  return { inspect, linkOutside };
}

test('opens what an agent delivered where the system has no O_NOFOLLOW', async () => {
  await expect(delivered().inspect()).resolves.toMatchObject({
    status: 'found',
    inspection: { kind: 'text', text: 'ok', folderFile: 'same' },
  });
});

test.each(['before it is looked at', 'just before it is opened'])(
  'refuses a link out of the folder that appears %s',
  async (when) => {
    const { inspect, linkOutside } = delivered();
    if (when === 'before it is looked at') linkOutside();
    else swap.now = linkOutside;
    await expect(inspect()).resolves.toEqual({
      status: 'unavailable',
      changed: true,
    });
  },
);
