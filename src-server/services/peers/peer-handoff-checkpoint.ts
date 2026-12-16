import { hash } from 'node:crypto';
import type { ConversationImportRequestV1 } from '@kontourai/station-contracts/peer-chat';
import { redactSecrets } from '@kontourai/station-shared/redaction';
import { quotedLines } from '../orchestration/quoted-text.js';

// Leave room for history under buildTranscriptSeed's recorded-work budget.
// Reject the whole patch when it cannot be shown and quoted intact.
export function portablePatch(patch: string): boolean {
  return (
    patch.startsWith('diff --git ') &&
    Buffer.byteLength(patch) <= 12 * 1024 &&
    Buffer.byteLength(quotedLines(patch).join('\n')) <= 12 * 1024 &&
    !/^(?:Binary files |GIT binary patch|(?:(?:old |new |deleted file |new file )mode|index [0-9a-f]+\.\.[0-9a-f]+) (?:120000|160000))/m.test(
      patch,
    ) &&
    !/[\p{Cf}\uFFFD]/u.test(patch) &&
    !/\p{Cc}/u.test(patch.replace(/[\t\n]/g, '')) &&
    !/^diff --git .*\/(?:\.env(?:\.|\s|$)|\.npmrc|\.netrc|\.ssh\/|credentials\b|id_(?:rsa|ecdsa|ed25519)\b|[^/\n]+\.(?:pem|key|p12)\b)/im.test(
      patch,
    ) &&
    !/-----BEGIN [^\n]*PRIVATE KEY-----/i.test(patch) &&
    redactSecrets(patch) === patch
  );
}

export function checkpointDigest(
  request: ConversationImportRequestV1,
  revision: string,
  patch: string,
): string {
  return hash(
    'sha256',
    JSON.stringify([
      'station.chat-checkpoint/v1',
      request.idempotencyKey,
      request.source.conversationId,
      request.source.title,
      request.source.agent,
      request.projectSlug,
      request.messages.map(({ id, role, text, importedFrom }) => [
        id,
        role,
        text,
        importedFrom,
      ]),
      request.omittedMessages,
      request.shortenedMessages,
      request.nonTextMessages,
      revision,
      patch,
    ]),
  );
}
