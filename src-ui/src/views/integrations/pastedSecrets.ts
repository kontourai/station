import {
  isSafeToolServerId,
  type ToolServerConfigIssue,
  toolServerConfigIssue,
} from '@kontourai/station-contracts/tool';
import type { IntegrationViewModel } from '@kontourai/station-sdk';

export const CONFIG_MESSAGES: Record<ToolServerConfigIssue, string> = {
  headers:
    'Station can’t keep literal headers for a remote server. Use sign-in instead.',
  arguments:
    'Station can’t keep a secret in arguments. Put it in an environment variable instead.',
  address:
    'Station can’t keep credentials, query parameters or a fragment in an address. Use a plain HTTP or HTTPS address.',
  definition: 'Enter a valid MCP configuration.',
};

type Draft = Pick<
  IntegrationViewModel,
  'id' | 'transport' | 'command' | 'args' | 'endpoint'
> & { displayName: string };

export interface PastedServer {
  draft: Draft;
  secureValues: Record<string, string>;
}

function record(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}

export function extractPastedSecrets(
  text: string,
  fallbackId = '',
  savedSecretNames: readonly string[] = [],
):
  | { candidates: PastedServer[]; cleaned: string; error?: never }
  | { error: string } {
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    return { error: 'Enter valid JSON from your MCP configuration.' };
  }
  if (!record(input)) return { error: CONFIG_MESSAGES.definition };
  const entries = Object.hasOwn(input, 'mcpServers')
    ? record(input.mcpServers)
      ? Object.entries(input.mcpServers)
      : []
    : [[fallbackId, input] as const];
  if (!entries.length || entries.length > 50)
    return { error: CONFIG_MESSAGES.definition };

  const candidates: PastedServer[] = [];
  const cleaned: Record<string, object> = {};
  for (const [id, definition] of entries) {
    if (
      (!isSafeToolServerId(id) && (id || Object.hasOwn(input, 'mcpServers'))) ||
      (id && !/^[a-z][a-z0-9._-]{0,79}$/i.test(id)) ||
      !record(definition)
    )
      return { error: CONFIG_MESSAGES.definition };
    const { command, args, url, endpoint, transport, headers, env } =
      definition;
    if (Object.hasOwn(definition, 'headers'))
      return { error: CONFIG_MESSAGES.headers };
    if (
      (command !== undefined && typeof command !== 'string') ||
      (args !== undefined &&
        (!Array.isArray(args) ||
          !args.every((arg) => typeof arg === 'string'))) ||
      (url !== undefined && typeof url !== 'string') ||
      (endpoint !== undefined && typeof endpoint !== 'string') ||
      (url !== undefined && endpoint !== undefined) ||
      (transport !== undefined &&
        transport !== 'stdio' &&
        transport !== 'sse' &&
        transport !== 'streamable-http') ||
      (env !== undefined && !record(env)) ||
      Object.keys(definition).some(
        (key) =>
          !['command', 'args', 'url', 'endpoint', 'transport', 'env'].includes(
            key,
          ),
      )
    )
      return { error: CONFIG_MESSAGES.definition };

    const draft = {
      id,
      displayName: id,
      transport: transport ?? (url || endpoint ? 'streamable-http' : 'stdio'),
      command,
      args,
      endpoint: url ?? endpoint,
    } satisfies Draft;
    const secrets: Array<[string, string]> = [];
    for (const [name, value] of Object.entries(env ?? {})) {
      if (
        draft.transport !== 'stdio' ||
        !/^[a-z_][a-z0-9_]{0,127}$/i.test(name) ||
        typeof value !== 'string'
      )
        return { error: CONFIG_MESSAGES.definition };
      if (value && value !== '${' + name + '}') secrets.push([name, value]);
    }
    const problem = toolServerConfigIssue({
      ...draft,
      headers,
      secureEnvNames: [...savedSecretNames, ...secrets.map(([name]) => name)],
    });
    if (problem) return { error: CONFIG_MESSAGES[problem] };
    candidates.push({ draft, secureValues: Object.fromEntries(secrets) });
    cleaned[id || 'tool-server'] = {
      ...(draft.transport === 'stdio'
        ? { command: draft.command, args: draft.args }
        : { transport: draft.transport, url: draft.endpoint }),
      ...(env && {
        env: Object.fromEntries(
          Object.keys(env).map((name) => [name, '${' + name + '}']),
        ),
      }),
    };
  }
  return {
    candidates,
    cleaned: JSON.stringify({ mcpServers: cleaned }, null, 2),
  };
}
