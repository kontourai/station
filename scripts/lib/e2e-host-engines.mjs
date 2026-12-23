/**
 * Browser suites run a Station on whatever computer started them, which may
 * hold a signed-in Claude Code, Codex or Kiro. Station looks for engines on the
 * PATH, in the login shell's PATH and in the usual install folders, so a test
 * that presses the wrong button could run a real program on a real account.
 *
 * Suites therefore get a PATH without any engine program, told not to look
 * elsewhere, and are refused if their Station still finds one. `smoke-live` is
 * the one suite that means to use the installed engines.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

/** Every program Station can run as an engine; a test keeps it complete. */
export const HOST_ENGINE_PROGRAMS = Object.freeze([
  'claude',
  'codex',
  'muse',
  'kiro-cli',
  'cursor-agent',
  'opencode',
  'goose',
  'qwen',
  'copilot',
  'grok',
  'vibe-acp',
  'agy',
  'gemini',
  'droid',
  'hermes',
  'pi-acp',
  'cline',
  'devin',
  'kimi',
  'kilo',
  'junie',
  'auggie',
]);

const isEngineProgram = (name) =>
  HOST_ENGINE_PROGRAMS.includes(name.replace(/\.(exe|cmd|bat|ps1)$/i, ''));

/**
 * The environment that hides the host's engines. A PATH folder holding one is
 * replaced by a folder of links to everything else in it, so Node, Git and the
 * rest still run. `remove` is the folder to delete afterwards.
 */
export function hiddenHostEnginesEnv(
  env = process.env,
  root = mkdtempSync(join(tmpdir(), 'station-e2e-path-')),
) {
  const folders = (env.PATH ?? '').split(delimiter).filter(Boolean);
  const path = folders.map((folder, index) => {
    let names;
    try {
      names = readdirSync(folder);
    } catch {
      return folder;
    }
    if (!names.some(isEngineProgram)) return folder;
    const shown = join(root, String(index));
    mkdirSync(shown);
    for (const name of names) {
      const target = join(folder, name);
      if (!isEngineProgram(name) && existsSync(target))
        symlinkSync(target, join(shown, name));
    }
    return shown;
  });
  return {
    env: {
      PATH: path.join(delimiter),
      STATION_DISABLE_LOGIN_PATH_RESOLVE: '1',
    },
    remove: root,
  };
}

/**
 * Ask the suite's own Station to look for engines now, and refuse the run if it
 * finds one, or if it could not look: neither proves the engines are hidden.
 */
export async function assertNoHostEngines(
  baseUrl,
  headers,
  fetchImpl = globalThis.fetch,
) {
  let seen = 'no answer';
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await fetchImpl(`${baseUrl}/acp/registry/recheck`, {
      method: 'POST',
      headers,
    });
    if (!response.ok) {
      seen = `HTTP ${response.status}`;
      continue;
    }
    const body = await response.json();
    const detection = (body?.data ?? body)?.detection;
    if (detection?.status !== 'observed') {
      seen = detection?.reason ?? 'no look was reported';
      continue;
    }
    const found = detection.engines
      .filter((engine) => engine.detected)
      .map((engine) => engine.name);
    if (found.length)
      throw new Error(
        `This suite's Station can see real engines on this computer (${found.join(', ')}), so a test could run one on a signed-in account. Add its program to HOST_ENGINE_PROGRAMS in scripts/lib/e2e-host-engines.mjs, or find how Station reached it.`,
      );
    return;
  }
  throw new Error(
    `Could not check that this suite's Station sees no real engine: ${seen}.`,
  );
}
