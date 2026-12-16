import commands from './nativeCommandContract.json';
import { invokeTauri } from './tauriInvoke';

export interface ProjectSite {
  origin: string;
  station: string;
  projectId: string;
  principalKey: string;
}

// Never forward a shared browser's credentials, path, search or fragment.
export function projectSiteOrigin(address: string): string | undefined {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return;
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    !url.hostname.includes('.') ||
    url.hostname.endsWith('.') ||
    /(^|\.)(localhost|local|internal|home\.arpa)$|^[\d.]+$/.test(url.hostname)
  )
    return;
  return url.origin;
}

export async function manageProjectSite(
  site: ProjectSite,
  action: 'open' | 'forget' | 'close',
) {
  const command = commands.projectBrowser;
  const reply = await invokeTauri<unknown>(command.name, {
    [command.keys[0]]: { ...site, action },
  });
  if (reply !== null) throw new Error('Unexpected Project browser response');
}
