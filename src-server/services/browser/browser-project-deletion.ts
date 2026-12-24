import { existsSync } from 'node:fs';
import { readdir, readlink, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { LocalTargetStore } from './browser-local-targets.js';
import { BrowserProjectSettingsStore } from './browser-project-settings.js';
import type { BrowserService } from './browser-service.js';
import {
  BrowserSessionRegistry,
  browserProjectProfilesDir,
} from './browser-session-registry.js';

/** Whether this Project's Browser was ever used: cookies, logins, history. */
export function hasBrowserData(
  stationHome: string,
  projectId: string,
): boolean {
  return existsSync(browserProjectProfilesDir(stationHome, projectId));
}

/** The process that has a Chromium profile open: its lock names host and pid. */
async function isOpen(profileDir: string): Promise<boolean> {
  let lock: string;
  try {
    lock = await readlink(join(profileDir, 'SingletonLock'));
  } catch {
    // No lock. Windows keeps an open file instead, and removing it fails.
    return false;
  }
  const pid = Number(lock.slice(lock.lastIndexOf('-') + 1));
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Removes everything the Browser keeps of a deleted Project: every person's
 * profile with its cookies and logins, the visited pages, its permissions and
 * local addresses. `false` when a browser still has a profile open: call it
 * again later.
 *
 * Without `service`, this Station runs no Browser now. What an earlier run
 * left is removed all the same, and no browser is started for it.
 */
export async function deleteBrowserProject(
  stationHome: string,
  projectId: string,
  service?: Pick<
    BrowserService,
    'registry' | 'projectSettings' | 'localTargets'
  >,
): Promise<boolean> {
  if (!service && !existsSync(join(stationHome, 'browser'))) return true;
  const { registry, projectSettings, localTargets } = service ?? {
    registry: new BrowserSessionRegistry({
      stationHome,
      hostResolver: {
        resolve: () => Promise.reject(new Error('The Browser is off')),
      },
    }),
    projectSettings: new BrowserProjectSettingsStore(stationHome),
    localTargets: new LocalTargetStore(stationHome),
  };
  // First, so that no browser writes into the folder while it is removed.
  await registry.deleteProject(projectId);
  projectSettings.deleteProject(projectId);
  localTargets.deleteProject(projectId);

  const profiles = browserProjectProfilesDir(stationHome, projectId);
  if (!existsSync(profiles)) return true;
  for (const person of await readdir(profiles))
    if (await isOpen(join(profiles, person))) return false;
  await rm(profiles, { recursive: true, force: true, maxRetries: 3 });
  return true;
}
