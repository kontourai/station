/**
 * Browser suites run a Station on whatever computer started them, which may
 * hold a signed-in Claude Code, Codex or Kiro. Station looks for engines on the
 * PATH, in the login shell's PATH and in the usual install folders, so a test
 * that presses the wrong button could run a real program on a real account.
 *
 * Suites therefore get a PATH without any engine program, told not to look
 * elsewhere, and none of the ways to a real sign-in: the macOS Keychain (looked
 * up by user name and config folder) and the sign-in variables. A run is refused
 * if its Station still finds an engine or a sign-in. `smoke-live` is the one
 * suite that means to use the installed engines.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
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

/** Variables that sign an engine in, or point it at another sign-in. */
const SIGN_IN_VARIABLES = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_SECURESTORAGE_CONFIG_DIR',
  'OPENAI_API_KEY',
];

const isEngineProgram = (name) =>
  HOST_ENGINE_PROGRAMS.includes(name.replace(/\.(exe|cmd|bat|ps1)$/i, ''));

/**
 * The environment that hides the host's engines. A PATH folder holding one is
 * replaced by a folder of links to everything else in it, so Node, Git and the
 * rest still run. `remove` is the folder to delete afterwards, and `probe` an
 * empty PATH folder for `assertNoHostSignIn`.
 */
export function hiddenHostEnginesEnv(
  env = process.env,
  root = mkdtempSync(join(tmpdir(), 'station-e2e-path-')),
) {
  const probe = join(root, 'probe');
  mkdirSync(probe);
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
      PATH: [probe, ...path].join(delimiter),
      STATION_DISABLE_LOGIN_PATH_RESOLVE: '1',
      // The Keychain holds an engine's sign-in under the user's name.
      USER: 'station-e2e',
      LOGNAME: 'station-e2e',
      // `undefined` erases a variable: `spawn` leaves such a key out.
      ...Object.fromEntries(SIGN_IN_VARIABLES.map((name) => [name, undefined])),
    },
    remove: root,
    probe,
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
    const { detection } = await response.json();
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

/** Engines whose sign-in Station reads itself, without running their program. */
const SIGN_IN_ENGINES = ['claude', 'codex'];

/**
 * Refuse a run whose Station can reach a real sign-in. Station only looks for
 * one when the engine's program is there, so a stand-in that does nothing is
 * shown to it for this one question: a spec that brings its own stub would
 * otherwise be the first to find out.
 */
export async function assertNoHostSignIn(
  baseUrl,
  headers,
  probe,
  fetchImpl = globalThis.fetch,
) {
  const standIns = SIGN_IN_ENGINES.map((name) => join(probe, name));
  try {
    for (const standIn of standIns) {
      writeFileSync(standIn, '#!/bin/sh\nexit 1\n');
      chmodSync(standIn, 0o755);
    }
    const response = await fetchImpl(
      `${baseUrl}/api/connections/agents/catalog`,
      {
        headers,
      },
    );
    const { data } = response.ok ? await response.json() : {};
    for (const name of SIGN_IN_ENGINES) {
      const checks = data?.find(({ id }) => id === name)?.prerequisites ?? [];
      const status = (part) =>
        checks.find(({ id }) => id === `${name}-${part}`)?.status;
      // A first-start Station does not look at this computer, and says so.
      if (status('host-discovery') === 'missing') continue;
      if (status('cli') !== 'installed')
        throw new Error(
          `Could not check that this suite's Station reaches no real ${name} sign-in: ${response.ok ? 'it did not see the stand-in' : `HTTP ${response.status}`}.`,
        );
      if (status('auth') === 'installed')
        throw new Error(
          `This suite's Station can use a real ${name} sign-in on this computer, so a test could spend it. Find where Station read it (the Keychain, a config folder or a variable) and hide it in scripts/lib/e2e-host-engines.mjs.`,
        );
    }
  } finally {
    for (const standIn of standIns) rmSync(standIn, { force: true });
  }
}
