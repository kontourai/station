/** Desktop stdio entry. Only the pairing number crosses back to the WebView. */
import { isAbsolute } from 'node:path';
import { installNodeHttpCompatibility } from '@kontourai/station-shared/node-http-compat';
import { serveConversationMcp } from './commands/conversation-mcp.js';
import { bindConversationTargets } from './commands/conversation-mcp-targets.js';
import {
  configureClientOrigin,
  configureRequestTimeout,
  parseCoreArgs,
} from './commands/core-api.js';
import { pairSavedStation } from './commands/environment.js';
import { setProfileCredentialStore } from './commands/profile-credentials.js';
import { createProfileKeyringStore } from './commands/profile-keyring.js';

async function main([action, origin, ...args]: string[]) {
  installNodeHttpCompatibility();
  configureClientOrigin();
  configureRequestTimeout();
  setProfileCredentialStore(createProfileKeyringStore());
  if (action === 'pair' && args.length === 1) {
    const [name] = args;
    await pairSavedStation(
      {
        name,
        deviceName: name,
        endpoint: origin,
        readOnly: true,
        timeoutSeconds: 120,
      },
      {
        stdout: () => {},
        onMatchNumber: (number) => process.stdout.write(number),
      },
    );
    return;
  }
  const [root, ...flags] = args;
  if (action !== 'serve' || !origin || !root || !isAbsolute(root))
    throw new Error('Invalid MCP invocation.');
  // The MCP client may inherit a different Station root from its own shell.
  process.env.STATION_ROOT = root;
  // Keep the primary profile pinned to the Station that generated the config.
  const targets = bindConversationTargets(
    origin,
    parseCoreArgs([action, ...flags]),
  );
  await serveConversationMcp(targets);
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : 'Station MCP could not start.',
  );
  process.exitCode = 1;
});
