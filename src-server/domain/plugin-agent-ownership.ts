import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRegularFileNoFollow } from './home-schema-gate.js';

/** One ownership marker shared by plugin installation and launch admission. */
export const PLUGIN_AGENT_OWNER_FILE = '.station-plugin-owner.json';

export function pluginAgentOwner(
  agentDir: string,
  maxBytes?: number,
): string | null {
  const marker = join(agentDir, PLUGIN_AGENT_OWNER_FILE);
  if (!existsSync(marker)) return null;
  const stats = lstatSync(marker);
  if (!stats.isFile() || stats.isSymbolicLink()) return null;
  try {
    const parsed = JSON.parse(
      maxBytes === undefined
        ? readFileSync(marker, 'utf-8')
        : readRegularFileNoFollow(agentDir, marker, { maxBytes }),
    ) as {
      plugin?: unknown;
    };
    return typeof parsed.plugin === 'string' ? parsed.plugin : null;
  } catch {
    return null;
  }
}

/** Generation binding used for runtime admission, separate from the historical
 * owner-only test used by resource cleanup. Missing/malformed markers refuse. */
export function pluginAgentInstallationBinding(agentDir: string): {
  plugin: string;
  generation?: string;
} | null {
  try {
    const value: unknown = JSON.parse(
      readRegularFileNoFollow(
        agentDir,
        join(agentDir, PLUGIN_AGENT_OWNER_FILE),
        { maxBytes: 1024 },
      ),
    );
    if (!value || typeof value !== 'object' || Array.isArray(value))
      return null;
    const marker = value as { plugin?: unknown; generation?: unknown };
    if (
      typeof marker.plugin !== 'string' ||
      (marker.generation !== undefined &&
        (typeof marker.generation !== 'string' ||
          marker.generation.length > 256))
    )
      return null;
    return {
      plugin: marker.plugin,
      ...(typeof marker.generation === 'string'
        ? { generation: marker.generation }
        : {}),
    };
  } catch {
    return null;
  }
}

/** Where an Agent's chats and what it remembers are stored. */
export const AGENT_CHATS_DIR = 'memory';
/** Beside kept chats: which plugin's Agent they were with. */
export const KEPT_AGENT_CHATS_FILE = '.station-kept-chats.json';

export function holdsFiles(directory: string): boolean {
  if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory())
    return false;
  return readdirSync(directory, { withFileTypes: true }).some((entry) =>
    entry.isDirectory() ? holdsFiles(join(directory, entry.name)) : true,
  );
}

/**
 * The chats an Agent left behind, or null when this folder is anything else.
 * `plugin` is null when a chat was still writing after its Agent was removed,
 * so nothing says whose it was.
 */
export function keptPluginAgentChats(
  agentDir: string,
): { plugin: string | null } | null {
  if (!lstatSync(agentDir).isDirectory()) return null;
  const names = readdirSync(agentDir);
  if (
    names.length === 0 ||
    names.some(
      (name) => name !== AGENT_CHATS_DIR && name !== KEPT_AGENT_CHATS_FILE,
    )
  )
    return null;
  // Every chat was deleted since: nothing here to protect.
  if (!holdsFiles(join(agentDir, AGENT_CHATS_DIR))) return { plugin: null };
  try {
    const kept: unknown = JSON.parse(
      readFileSync(join(agentDir, KEPT_AGENT_CHATS_FILE), 'utf-8'),
    );
    const plugin = (kept as { plugin?: unknown } | null)?.plugin;
    return { plugin: typeof plugin === 'string' ? plugin : null };
  } catch {
    return { plugin: null };
  }
}
