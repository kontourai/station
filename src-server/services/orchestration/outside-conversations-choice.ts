import { lstat, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppConfig } from '@kontourai/station-contracts/config';

/**
 * "Conversations outside projects" (`attachedSessionsOutsideProjects`) is off
 * unless a person turned it on. Until 2026-12 a config that named no value
 * read as on. New homes have stored `false` since #3715, but an older home
 * follows these conversations only because the value is missing, and Reset
 * Station settings, which removes stored values, turned it on everywhere.
 *
 * Now a missing value reads as off. So that no home stops following without a
 * word, a home that names no value gets `true` written down, once, at the
 * first start that knows this rule. The marker says that has happened: a
 * later Reset removes the value for good.
 *
 * The marker is its own file because older builds validate `app.json`
 * strictly and must still start after a rollback.
 */
function settledMarker(homeDir: string): string {
  return join(homeDir, 'config', 'outside-conversations-choice-settled');
}

export async function settleOutsideConversationsChoice(
  homeDir: string,
  configLoader: {
    mutateAppConfig(
      mutate: (current: Readonly<AppConfig>) => Partial<AppConfig>,
    ): Promise<unknown>;
  },
): Promise<'kept-on' | 'already-set' | 'already-settled'> {
  const marker = settledMarker(homeDir);
  if (await exists(marker)) return 'already-settled';
  let keptOn = false;
  // Written before the marker: a failure between the two repeats this step at
  // the next start, which then finds the value set.
  await configLoader.mutateAppConfig((current) => {
    keptOn = current.attachedSessionsOutsideProjects === undefined;
    return keptOn ? { attachedSessionsOutsideProjects: true } : {};
  });
  await mkdir(join(homeDir, 'config'), { recursive: true });
  await writeFile(marker, '', { mode: 0o600 });
  return keptOn ? 'kept-on' : 'already-set';
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}
