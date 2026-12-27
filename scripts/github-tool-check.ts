/**
 * Does Station's way of fetching GitHub's own tool still work? On a machine
 * that is thrown away it downloads the pinned build from GitHub, as Station
 * does, puts it into a new home and asks it for its version. It starts no
 * sign-in. Part of the weekly check of the engine installers.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GitHubTool } from '../src-server/services/setup/github-tool.js';
import { githubToolFolder } from '../src-server/services/setup/station-tools.js';
import { withoutRunner } from './engine-install-check.js';

/** Why it doesn't work here, or undefined. */
export async function whyGitHubToolFails(
  tool: Pick<GitHubTool, 'fetch' | 'failure' | 'version'>,
  ask: () => string,
): Promise<string | undefined> {
  // GitHub may be away for a moment: that must not count.
  for (let attempt = 1; ; attempt += 1) {
    if ((await tool.fetch()).exitCode === 0) break;
    if (attempt === 2) return `It could not be fetched: ${tool.failure}`;
  }
  let answer: string;
  try {
    answer = ask();
  } catch {
    return 'It was fetched, but does not start';
  }
  return answer.startsWith(`gh version ${tool.version} `)
    ? undefined
    : 'It was fetched, but answers with another version';
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (
    process.env.GITHUB_ACTIONS !== 'true' ||
    process.env.RUNNER_ENVIRONMENT !== 'github-hosted'
  )
    throw new Error('It only starts on a GitHub-hosted runner.');
  const home = mkdtempSync(join(tmpdir(), 'github-tool-check-'));
  const tool = new GitHubTool(home);
  const began = Date.now();
  const reason = await whyGitHubToolFails(tool, () =>
    execFileSync(
      join(
        githubToolFolder(home),
        process.platform === 'win32' ? 'gh.exe' : 'gh',
      ),
      ['--version'],
      {
        encoding: 'utf8',
        env: { ...withoutRunner(process.env), GH_CONFIG_DIR: home },
        timeout: 60_000,
        windowsHide: true,
      },
    ),
  );
  const seconds = Math.round((Date.now() - began) / 1000);
  console.log(
    reason
      ? `::error::GitHub's tool on ${process.platform}: ${reason}.`
      : `GitHub's tool ${tool.version} on ${process.platform}: fetched and started in ${seconds} s.`,
  );
  process.exit(reason ? 1 : 0);
}
