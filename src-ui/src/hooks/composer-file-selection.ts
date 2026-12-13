import {
  CHAT_ATTACHMENT_MAX_COUNT,
  CHAT_ATTACHMENT_MAX_TOTAL_BYTES,
} from '@kontourai/station-contracts/chat-attachment';
import type {
  FileIntakeOperation,
  FileIntakeResult,
} from '../lib/conversation-file-intake';
import type { FileAttachment } from '../types';
import {
  type RefusedAttachment,
  readChatAttachmentFiles,
} from '../utils/chatAttachments';
import { StationUiError } from '../utils/StationUiError';
import { describeStationFailure } from '../utils/stationFailure';
import type { useComposerAttachments } from './useComposerAttachments';

type Options = Parameters<typeof useComposerAttachments>[0];

/** Load the file reader and commit checks on selection, never on composer mount. */
export async function selectComposerFiles(
  files: File[],
  options: Options,
  operation: FileIntakeOperation | undefined,
  current: () => boolean,
  setRefusals: (files: RefusedAttachment[]) => void,
  setError: (message: string | null) => void,
  stage: (files: FileAttachment[]) => void,
): Promise<FileIntakeResult> {
  if (!current())
    return { added: 0, errors: ['Station access changed before file intake.'] };
  const result = await readChatAttachmentFiles(
    files,
    options.getCurrentAttachments?.() ?? options.attachments,
    options.capabilities,
  );
  if (!current())
    return {
      added: 0,
      errors: ['The target changed before file intake completed.'],
    };
  setRefusals(result.refusals ?? []);
  if (
    operation?.allOrNothing &&
    (result.errors.length || result.attachments.length !== files.length)
  ) {
    const errors = result.errors.length
      ? result.errors
      : ['The files could not all be attached.'];
    setError(errors[0]!);
    return { added: 0, errors };
  }
  const existing = options.getCurrentAttachments?.() ?? options.attachments;
  if (
    existing.length + result.attachments.length > CHAT_ATTACHMENT_MAX_COUNT ||
    [...existing, ...result.attachments].reduce(
      (sum, file) => sum + file.size,
      0,
    ) > CHAT_ATTACHMENT_MAX_TOTAL_BYTES
  ) {
    const message =
      'The destination attachments changed while reading these files. Check its current files and try again.';
    setError(message);
    return { added: 0, errors: [message] };
  }
  if (result.attachments.length) {
    // The composer commits its current draft and files together, before
    // staging starts. A refused draft must leave no partial attachment.
    try {
      if (operation?.draftText === undefined)
        options.onAddAttachments(result.attachments);
      else options.onAddAttachments(result.attachments, operation.draftText);
    } catch (error) {
      const message =
        error instanceof StationUiError
          ? describeStationFailure(error).body
          : 'Could not attach the files. Try again.';
      setError(message);
      return { added: 0, errors: [message] };
    }
    stage(result.attachments);
  }
  setError(result.errors[0] ?? null);
  return { added: result.attachments.length, errors: result.errors };
}

export async function readReplacement(files: File[], options: Options) {
  return readChatAttachmentFiles(files, [], options.capabilities);
}
