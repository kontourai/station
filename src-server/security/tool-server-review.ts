import { createHmac, randomBytes } from 'node:crypto';
import type { ToolDef } from '@kontourai/station-contracts/tool';

const key = randomBytes(32);

export function toolServerExecutionReview(
  def: ToolDef,
  instanceId?: string,
): string {
  const sorted = (record?: Record<string, string>) =>
    Object.entries(record ?? {}).sort(([a], [b]) => a.localeCompare(b));
  return createHmac('sha256', key)
    .update(
      JSON.stringify([
        def.id,
        instanceId,
        def.transport ?? 'stdio',
        def.command,
        def.args ?? [],
        def.endpoint,
        def.cwd,
        sorted(def.env),
        sorted(def.secretEnvRefs),
        sorted(def.headers),
        def.oauthClient,
        def.credentialOwnership,
      ]),
    )
    .digest('hex');
}
