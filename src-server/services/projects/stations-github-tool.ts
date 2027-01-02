import { findCliBinaryAsync } from '../../providers/auth/cli-auth.js';
import { isStationsGitHubTool } from '../setup/station-tools.js';

/**
 * Station's own copy of GitHub's tool, when that is the one it uses and the
 * address is GitHub's. The person's Git settings never name that copy, so
 * Station lends it (`hardening.githubTool`) to the two commands a person
 * presses for: a clone and a push. An agent's own commands don't get it.
 */
export async function stationsGitHubToolFor(
  address: string,
): Promise<string | undefined> {
  if (!/^https:\/\/(?:[^@/]*@)?github\.com\//i.test(address)) return undefined;
  const file = await findCliBinaryAsync('gh');
  return file && isStationsGitHubTool(file) ? file : undefined;
}
