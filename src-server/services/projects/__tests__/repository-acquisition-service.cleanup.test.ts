import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { RepositoryAcquisitionService } from '../repository-acquisition-service.js';

const temp = trackTempDirs();

function receipt(
  home: string,
  phase: 'acquiring' | 'ready' | 'cancelled' = 'acquiring',
) {
  const id = randomUUID();
  const directory = join(home, 'repository-acquisitions', id);
  const checkout = join(directory, 'checkout-1');
  mkdirSync(checkout, { recursive: true });
  const operation = join(directory, 'operation.json');
  writeFileSync(
    operation,
    JSON.stringify({
      schemaVersion: 1,
      request: { requestId: id, sourceUrl: join(home, 'mirror') },
      attempt: 1,
      checkoutPath: checkout,
      phase,
      ...(phase === 'ready'
        ? {
            canonicalRemote: 'git.example.test/repo',
            resolvedCommit: '1'.repeat(40),
          }
        : {}),
      updatedAt: '2026-01-01T00:00:00.000Z',
    }),
  );
  return { id, directory, checkout, operation };
}

test.each(['request', 'checkout'] as const)(
  'cancel and startup keep outside bytes behind a symlinked %s directory',
  async (target) => {
    const home = temp('acquisition-root-');
    const outside = temp('acquisition-outside-');
    const current = receipt(home);
    const linked = target === 'request' ? current.directory : current.checkout;
    const saved = readFileSync(current.operation);
    const outsideCheckout =
      target === 'request' ? join(outside, 'checkout-1') : outside;
    mkdirSync(outsideCheckout, { recursive: true });
    writeFileSync(join(outsideCheckout, 'keep'), 'outside bytes');
    if (target === 'request')
      writeFileSync(join(outside, 'operation.json'), saved);
    rmSync(linked, { recursive: true });
    symlinkSync(outside, linked, 'junction');
    const service = new RepositoryAcquisitionService(home);
    expect(await service.cancel(current.id)).toMatchObject({
      phase: 'cancelled',
      cleanup: 'pending',
    });
    await service.reconcileInterrupted();
    expect(service.get(current.id)).toMatchObject({
      phase: 'cancelled',
      cleanup: 'pending',
    });
    expect(readFileSync(join(outsideCheckout, 'keep'), 'utf8')).toBe(
      'outside bytes',
    );
  },
);

test('startup removes the interrupted checkout without following links inside it', async () => {
  const home = temp('acquisition-root-');
  const outside = temp('acquisition-outside-');
  const current = receipt(home);
  writeFileSync(join(outside, 'keep'), 'outside bytes');
  symlinkSync(outside, join(current.checkout, 'linked'), 'junction');
  const service = new RepositoryAcquisitionService(home);
  await service.reconcileInterrupted();
  expect(service.get(current.id)).toMatchObject({
    phase: 'failed',
    interrupted: true,
    error: 'The clone stopped when Station restarted.',
  });
  expect(service.get(current.id)?.cleanup).toBeUndefined();
  expect(existsSync(current.checkout)).toBe(false);
  expect(readFileSync(join(outside, 'keep'), 'utf8')).toBe('outside bytes');
});

test('a Project folder inside the checkout survives cancel and the sweep retries deferred cleanup', async () => {
  const home = temp('acquisition-root-');
  const current = receipt(home);
  const workingDirectory = join(current.checkout, 'project');
  mkdirSync(workingDirectory);
  const projectLink = join(home, 'bound-project');
  symlinkSync(workingDirectory, projectLink, 'junction');
  let projects = [{ workingDirectory: projectLink }];
  const service = new RepositoryAcquisitionService(home, () => projects);
  expect(await service.cancel(current.id)).toMatchObject({
    cleanup: 'pending',
  });
  await service.reconcileInterrupted();
  expect(existsSync(workingDirectory)).toBe(true);
  expect(service.get(current.id)).toMatchObject({ cleanup: 'pending' });
  projects = [];
  await service.reconcileInterrupted();
  expect(existsSync(current.checkout)).toBe(false);
  expect(service.get(current.id)?.cleanup).toBeUndefined();
});

test('cancel rechecks the request directory after resolving Project folders', async () => {
  const home = temp('acquisition-root-');
  const outside = temp('acquisition-outside-');
  const current = receipt(home);
  const moved = join(home, 'moved');
  const outsideCheckout = join(outside, 'checkout-1');
  mkdirSync(outsideCheckout);
  const sentinel = join(outsideCheckout, 'keep');
  writeFileSync(sentinel, 'outside bytes');
  const service = new RepositoryAcquisitionService(home, () => {
    renameSync(current.directory, moved);
    symlinkSync(outside, current.directory, 'junction');
    return [];
  });
  await service.cancel(current.id);
  expect(readFileSync(sentinel, 'utf8')).toBe('outside bytes');
  expect(existsSync(join(moved, 'checkout-1'))).toBe(true);
});

test('startup preserves a checkout inside an owning Project within the acquisition root', async () => {
  const home = temp('acquisition-root-');
  const current = receipt(home);
  const service = new RepositoryAcquisitionService(home, () => [
    { workingDirectory: current.directory },
  ]);
  await service.reconcileInterrupted();
  expect(service.get(current.id)).toMatchObject({
    phase: 'failed',
    interrupted: true,
    cleanup: 'pending',
  });
  expect(existsSync(current.checkout)).toBe(true);
});

test('startup cleans unclaimed checkouts recorded as cancelled by an older Station', async () => {
  const home = temp('acquisition-root-');
  const current = receipt(home, 'cancelled');
  const service = new RepositoryAcquisitionService(home);
  await service.reconcileInterrupted();
  expect(service.get(current.id)?.phase).toBe('cancelled');
  expect(existsSync(current.checkout)).toBe(false);
});

test('ready, corrupt and live-locked checkouts are kept by startup', async () => {
  const home = temp('acquisition-root-');
  const ready = receipt(home, 'ready');
  const corrupt = receipt(home);
  const live = receipt(home);
  writeFileSync(corrupt.operation, '{incomplete');
  const release = await acquireFileMutationLockAsync(
    join(dirname(live.checkout), 'operation.mutation'),
  );
  const service = new RepositoryAcquisitionService(home);
  try {
    await expect(service.cancel(ready.id)).rejects.toThrow('verified checkout');
    await service.reconcileInterrupted();
    for (const { checkout } of [ready, corrupt, live])
      expect(existsSync(checkout)).toBe(true);
    expect(service.get(live.id)?.phase).toBe('acquiring');
    expect(service.get(ready.id)?.phase).toBe('ready');
    expect(readFileSync(corrupt.operation, 'utf8')).toBe('{incomplete');
  } finally {
    await release();
  }
});
