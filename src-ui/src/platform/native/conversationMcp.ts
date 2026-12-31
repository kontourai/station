import { MATCH_NUMBER_PATTERN } from '@kontourai/station-contracts/environment-security';
import commands from './nativeCommandContract.json';
import { invokeTauri, loadTauriChannel } from './tauriInvoke';

export interface McpLaunch {
  command: string;
  script: string;
  root: string;
}

function installedPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^(?:\/|[a-z]:\\)/i.test(value) &&
    !/[\r\n\0]/.test(value)
  );
}

/** Only the native host can select the program or resolve its install path. */
export async function desktopMcp(
  station: string,
  pair?: { profile: string; onNumber: (value: string) => void },
): Promise<McpLaunch | null> {
  const command = commands.conversationMcp;
  const onNumber = pair ? new (await loadTauriChannel())<string>() : null;
  if (onNumber && pair) {
    onNumber.onmessage = (value) => {
      if (typeof value === 'string' && MATCH_NUMBER_PATTERN.test(value))
        pair.onNumber(value);
    };
  }
  const result = await invokeTauri<Partial<McpLaunch> | null>(command.name, {
    [command.keys[0]]: station,
    [command.keys[1]]: pair?.profile ?? null,
    [command.keys[2]]: onNumber,
  });
  if (
    result &&
    installedPath(result.command) &&
    installedPath(result.script) &&
    installedPath(result.root) &&
    /[\\/]station-node(?:\.exe)?$/.test(result.command) &&
    /[\\/]dist-server[\\/]station-mcp\.js$/.test(result.script)
  )
    return {
      command: result.command,
      script: result.script,
      root: result.root,
    };
  return null;
}
