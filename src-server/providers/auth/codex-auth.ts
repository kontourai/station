import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { engineAllowedByManagedPolicy } from '../../security/managed-engine-limits.js';
import {
  fileChangedAt,
  latest,
  readKeychainChangedAt,
  readKeychainSignIn,
} from './claude-auth.js';
import type { CliAuthState } from './cli-auth.js';

type CodexCredentials = {
  tokens?: {
    access_token?: unknown;
  };
  OPENAI_API_KEY?: unknown;
};

/**
 * archive#896 wave 2: Codex's global config dir, mirroring the Codex CLI's own
 * resolution order (`CODEX_HOME` when set, else `~/.codex`).
 */
export function defaultCodexGlobalConfigDir(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  return env.CODEX_HOME?.trim() || join(home, '.codex');
}

export function codexCredentialPath(configDir: string): string {
  return join(configDir, 'auth.json');
}

function hasCodexCredential(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const { tokens, OPENAI_API_KEY: apiKey } = value as CodexCredentials;
  const accessToken = tokens?.access_token;
  return (
    (typeof accessToken === 'string' && accessToken.length > 0) ||
    (typeof apiKey === 'string' && apiKey.length > 0)
  );
}

/** Recognize a top-level opt-in to the direct Keychain store. */
async function codexMacCredentialStore(
  configDir: string,
): Promise<'auto' | 'keyring' | 'ephemeral' | 'file'> {
  try {
    const config = await readFile(join(configDir, 'config.toml'), 'utf8');
    const topLevel = config.split(/^[\t ]*\[/m, 1)[0];
    // Multiline values are ambiguous without a TOML parser.
    if (topLevel.includes('"""') || topLevel.includes("'''")) return 'file';
    const store =
      /^[\t ]*(?:cli_auth_credentials_store|"cli_auth_credentials_store"|'cli_auth_credentials_store')[\t ]*=[\t ]*(["'])(auto|keyring|ephemeral|file)\1[\t ]*(?:#[^\r\n]*)?\r?$/m.exec(
        topLevel,
      )?.[2];
    if (store === 'auto' || store === 'keyring' || store === 'ephemeral')
      return store;
    return 'file';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'file';
    throw error;
  }
}

/** Codex scopes the generic password account to the canonical CODEX_HOME. */
async function codexKeychainEntry(configDir: string) {
  const hash = createHash('sha256')
    .update(await realpath(configDir))
    .digest('hex')
    .slice(0, 16);
  return { service: 'Codex Auth', account: `cli|${hash}` };
}

/** When Codex's own login was last written, by a sign-in or a renewal. */
export async function codexLoginChangedAt(
  configDir: string = defaultCodexGlobalConfigDir(),
): Promise<Date | undefined> {
  if (!engineAllowedByManagedPolicy('codex')) return undefined;
  try {
    const store =
      platform() === 'darwin'
        ? await codexMacCredentialStore(configDir)
        : 'file';
    const entry =
      store === 'keyring' || store === 'auto'
        ? await codexKeychainEntry(configDir)
        : undefined;
    return latest(
      await Promise.all([
        entry && readKeychainChangedAt(entry.service, entry.account),
        fileChangedAt(codexCredentialPath(configDir)),
      ]),
    );
  } catch {
    return undefined;
  }
}

/** Reads Codex's local sign-in without starting Codex. */
export async function detectCodexAuthState(
  configDir: string,
): Promise<CliAuthState> {
  // #4515: a disallowed engine's credentials are not read.
  if (!engineAllowedByManagedPolicy('codex')) return 'unknown';
  try {
    if (platform() === 'darwin') {
      const store = await codexMacCredentialStore(configDir);
      if (store === 'ephemeral') return 'unauthenticated';
      if (store === 'keyring' || store === 'auto') {
        const { service, account } = await codexKeychainEntry(configDir);
        const keychain = await readKeychainSignIn(
          service,
          account,
          hasCodexCredential,
        );
        if (keychain !== undefined) return keychain;
        if (store === 'keyring') return 'unauthenticated';
      }
    }
    const credentials: unknown = JSON.parse(
      await readFile(codexCredentialPath(configDir), 'utf8'),
    );
    return hasCodexCredential(credentials)
      ? 'authenticated'
      : 'unauthenticated';
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? 'unauthenticated'
      : 'unknown';
  }
}
