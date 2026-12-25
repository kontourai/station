import { existsSync } from 'node:fs';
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

/**
 * Removes everything the Browser keeps of a deleted Project. It rejects while
 * something is left; call it again then.
 *
 * Without `service`, this Station runs no Browser now. What an earlier run
 * left is removed all the same, and no browser is started for it.
 */
export async function deleteBrowserProject(
  stationHome: string,
  projectId: string,
  service?: Pick<BrowserService, 'removeProject'>,
): Promise<void> {
  if (service) return service.removeProject(projectId);
  if (!existsSync(join(stationHome, 'browser'))) return;
  const registry = new BrowserSessionRegistry({
    stationHome,
    hostResolver: {
      resolve: () => Promise.reject(new Error('The Browser is off')),
    },
  });
  await registry.removeProjectProfiles(projectId);
  new LocalTargetStore(stationHome).removeProject(projectId);
  new BrowserProjectSettingsStore(stationHome).removeProject(projectId);
}
