import type { ToolDef } from '@kontourai/station-contracts/tool';

export interface AppResourceRequest {
  endpoint: string;
  uri: string;
  action: 'status' | 'read';
}

/** The request confirms the saved destination. It never selects an arbitrary URL or account. */
export function matchesAppResource(def: ToolDef, input: AppResourceRequest) {
  if (
    def.kind !== 'mcp' ||
    def.transport !== 'streamable-http' ||
    def.credentialOwnership?.owner !== 'principal' ||
    def.credentialOwnership.allowInstanceFallback ||
    !def.endpoint ||
    !def.appResourceUri ||
    def.endpoint !== input.endpoint ||
    def.appResourceUri !== input.uri ||
    def.command ||
    def.args?.length ||
    Object.keys(def.env ?? {}).length ||
    Object.keys(def.secretEnvRefs ?? {}).length ||
    def.storedEnvNames?.length ||
    Object.keys(def.headers ?? {}).length > 0
  )
    return false;
  const endpoint = new URL(def.endpoint);
  const uri = new URL(def.appResourceUri);
  return (
    endpoint.origin === uri.origin &&
    [endpoint, uri].every(
      (url) =>
        url.protocol === 'https:' &&
        !url.username &&
        !url.password &&
        !/[?#]/.test(url.href),
    )
  );
}

export function appResourceJson(result: unknown, uri: string): string {
  const contents = (result as { contents?: unknown })?.contents;
  const item =
    Array.isArray(contents) && contents.length === 1 ? contents[0] : null;
  if (
    item?.uri !== uri ||
    item.mimeType !== 'application/json' ||
    typeof item.text !== 'string' ||
    Buffer.byteLength(item.text) > 8 * 1024 * 1024
  )
    throw new Error('Invalid connected resource');
  JSON.parse(item.text);
  return item.text;
}
