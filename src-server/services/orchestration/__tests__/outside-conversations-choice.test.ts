import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { attachedSessionsOutsideProjectsEnabled } from '../attached-session-follow-service.js';
import { settleOutsideConversationsChoice } from '../outside-conversations-choice.js';

vi.mock(
  '@kontourai/station-shared/lifecycle-events',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@kontourai/station-shared/lifecycle-events')
      >();
    return {
      ...actual,
      acquireFileMutationLockAsync: (lock: string) =>
        actual.acquireFileMutationLockAsync(lock, {
          birthFingerprint: () => 'outside-conversations-choice-test',
        }),
    };
  },
);

const makeTempDir = trackTempDirs();
const loaders: ConfigLoader[] = [];

afterEach(() => {
  for (const loader of loaders.splice(0)) loader.dispose();
});

function open(home: string) {
  const loader = new ConfigLoader({ projectHomeDir: home });
  loaders.push(loader);
  return loader;
}

/** A home from before 2026-10-16: its config never recorded this choice. */
function homeWithoutRecordedChoice() {
  const home = makeTempDir('station-outside-conversations-');
  mkdirSync(join(home, 'config'), { recursive: true });
  writeFileSync(
    join(home, 'config', 'app.json'),
    JSON.stringify({ defaultModel: 'kept' }),
  );
  return home;
}

const stored = (home: string) =>
  JSON.parse(readFileSync(join(home, 'config', 'app.json'), 'utf-8'))
    .attachedSessionsOutsideProjects;

const follows = (home: string) =>
  attachedSessionsOutsideProjectsEnabled(() => open(home).loadAppConfig());

test('a home that followed outside conversations only for want of a value keeps following them, written down once', async () => {
  const home = homeWithoutRecordedChoice();

  expect(await settleOutsideConversationsChoice(home, open(home))).toBe(
    'kept-on',
  );
  expect(stored(home)).toBe(true);
  await expect(follows(home)).resolves.toBe(true);
});

test('Reset turns it off for good: neither the next poll nor the next start brings it back', async () => {
  const home = homeWithoutRecordedChoice();
  await settleOutsideConversationsChoice(home, open(home));

  // What "Reset Station settings" sends for a stored key.
  await open(home).updateAppConfig({
    attachedSessionsOutsideProjects: null,
  } as never);

  await expect(follows(home)).resolves.toBe(false);
  expect(await settleOutsideConversationsChoice(home, open(home))).toBe(
    'already-settled',
  );
  await expect(follows(home)).resolves.toBe(false);
});

test('a new home stays off, also after a Reset and another start', async () => {
  const home = makeTempDir('station-outside-conversations-');

  expect(await settleOutsideConversationsChoice(home, open(home))).toBe(
    'already-set',
  );
  await expect(follows(home)).resolves.toBe(false);

  await open(home).updateAppConfig({
    attachedSessionsOutsideProjects: null,
  } as never);
  await settleOutsideConversationsChoice(home, open(home));
  await expect(follows(home)).resolves.toBe(false);
});

test('a saved off is never changed', async () => {
  const home = homeWithoutRecordedChoice();
  await open(home).updateAppConfig({ attachedSessionsOutsideProjects: false });

  expect(await settleOutsideConversationsChoice(home, open(home))).toBe(
    'already-set',
  );
  expect(stored(home)).toBe(false);
});

test('a failed write leaves the choice open, so the next start keeps it on', async () => {
  const home = homeWithoutRecordedChoice();
  await expect(
    settleOutsideConversationsChoice(home, {
      mutateAppConfig: () => Promise.reject(new Error('disk full')),
    }),
  ).rejects.toThrow('disk full');

  expect(await settleOutsideConversationsChoice(home, open(home))).toBe(
    'kept-on',
  );
});

test('a home whose marker is lost keeps an existing choice', async () => {
  const home = homeWithoutRecordedChoice();
  await settleOutsideConversationsChoice(home, open(home));
  const marker = join(home, 'config', 'outside-conversations-choice-settled');
  expect(existsSync(marker)).toBe(true);
  rmSync(marker);
  await open(home).updateAppConfig({ attachedSessionsOutsideProjects: false });

  expect(await settleOutsideConversationsChoice(home, open(home))).toBe(
    'already-set',
  );
  expect(stored(home)).toBe(false);
});
