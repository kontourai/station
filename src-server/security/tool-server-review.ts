import { createHmac, randomBytes } from 'node:crypto';
import type { ToolDef } from '@kontourai/station-contracts/tool';
import { recordRevision } from '../utils/record-revision.js';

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

/**
 * Names the version of a tool server a reader was shown, over the settings its
 * page saves. Health checks, sign-in state and the tool list are not part of
 * it, so a check that finishes does not make an open draft out of date. The
 * launch goes in through the review above, which is keyed because arguments
 * can hold secrets.
 */
export function toolServerRevision(def: ToolDef): string {
  return recordRevision([
    toolServerExecutionReview(def),
    def.displayName ?? '',
    def.description ?? '',
    def.contentTrust ?? 'trusted',
    def.trustReadOnlyHints ?? null,
    def.untrustedContentPermissions ?? null,
  ]);
}
