import {
  type ChatAttachmentInput,
  type PersistedChatAttachment,
  parseChatAttachmentDataUrl,
  validateChatAttachments,
} from '@kontourai/station-contracts/chat-attachment';
import { AttachmentInputUnsupportedError } from '../adapter-shape.js';

export function assertProviderChatAttachments(
  provider: { displayName: string; capabilities: readonly string[] },
  attachments: ChatAttachmentInput[],
): void {
  const error = validateChatAttachments(attachments);
  if (error) throw new Error(error);
  for (const kind of ['image', 'file'] as const) {
    if (
      attachments.some((attachment) => attachment.kind === kind) &&
      !provider.capabilities.includes(`${kind}-input`)
    )
      throw new Error(
        `${provider.displayName} does not support ${kind} attachments.`,
      );
  }
}

/**
 * #3837: the adapter boundary's own refusal of an attachment kind the adapter
 * does not declare (`image-input`, `file-input`), before anything reaches the
 * engine. Orchestration checks the same capabilities first; this keeps a
 * direct adapter caller from sending an attachment the engine would drop.
 */
export function refuseUndeclaredAttachments(
  provider: { displayName: string; capabilities: readonly string[] },
  attachments: readonly ChatAttachmentInput[] | undefined,
): void {
  for (const kind of ['image', 'file'] as const) {
    if (
      attachments?.some((attachment) => attachment.kind === kind) &&
      !provider.capabilities.includes(`${kind}-input`)
    )
      throw new AttachmentInputUnsupportedError(
        `${provider.displayName} does not support ${kind} attachments.`,
      );
  }
}

/**
 * Narrow a persisted attachment back to a dispatchable one (archive#3374).
 *
 * Server-side rather than beside `PersistedChatAttachment` in the contracts
 * package: re-dispatching a recorded turn is a server concern, and this module
 * is already where the other attachment decode/refuse helpers live.
 */
function persistedChatAttachmentBytes(
  attachment: PersistedChatAttachment,
): ChatAttachmentInput | undefined {
  return attachment.dataUrl === undefined
    ? undefined
    : { ...attachment, dataUrl: attachment.dataUrl };
}

/**
 * Every attachment, or nothing. A caller re-dispatching a recorded turn must
 * not quietly send the model a subset of what the user attached, so a single
 * unresolved reference withdraws the whole set and lets the caller decide.
 */
export function dispatchableChatAttachments(
  attachments: readonly PersistedChatAttachment[] | undefined,
): ChatAttachmentInput[] | undefined {
  if (!attachments?.length) return undefined;
  const resolved: ChatAttachmentInput[] = [];
  for (const attachment of attachments) {
    const bytes = persistedChatAttachmentBytes(attachment);
    if (!bytes) return undefined;
    resolved.push(bytes);
  }
  return resolved;
}

interface DecodedChatAttachment {
  attachment: ChatAttachmentInput;
  base64: string;
}

export function decodeChatAttachments(
  attachments: ChatAttachmentInput[] | undefined,
): DecodedChatAttachment[] {
  if (!attachments?.length) return [];
  const error = validateChatAttachments(attachments);
  if (error) throw new Error(error);
  return attachments.map((attachment) => {
    const parsed = parseChatAttachmentDataUrl(attachment.dataUrl);
    if (!parsed) {
      throw new Error(`${attachment.name} contains invalid attachment data.`);
    }
    return { attachment, base64: parsed.base64 };
  });
}

export function decodeUtf8Attachment(decoded: DecodedChatAttachment): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(
      Buffer.from(decoded.base64, 'base64'),
    );
  } catch {
    throw new Error(`${decoded.attachment.name} is not valid UTF-8 text.`);
  }
}

export function rejectFileAttachments(
  providerName: string,
  decoded: DecodedChatAttachment[],
): void {
  const unsupported = decoded.find(
    ({ attachment }) => attachment.kind === 'file',
  );
  if (unsupported) {
    // #3837: a coded, pre-effect refusal, as every adapter's must be.
    throw new AttachmentInputUnsupportedError(
      // Canned (#1796 pattern): the user's file name is not interpolated —
      // this text reaches a Markdown surface — and it claims nothing about
      // images, which the same engine may also refuse.
      `${providerName} cannot take non-image files. Paste the file's text into the message instead.`,
    );
  }
}
