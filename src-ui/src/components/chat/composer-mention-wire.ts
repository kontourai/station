import { citationLabel } from '../../utils/citation-model';
import { StationUiError } from '../../utils/StationUiError';
import {
  canonicalSessionReferenceUrl,
  citationAnchorDisplayEnd,
  composerDisplayValue,
  hasComposerTokens,
  insertComposerCitationAnchor,
  MAX_COMPOSER_CITATIONS,
  MAX_PULL_REQUEST_REFERENCES,
  parseComposerCitationAnchors,
  parseComposerMentions,
  parseComposerPullRequestReferences,
  parseComposerSessionReferences,
  pullRequestReferenceMarkdown,
  safeSessionReferenceLabel,
  sessionReferenceReadInstruction,
} from './composer-mentions';

const TOKEN_PREFIX = '@[m:';
const REFERENCE_TOKEN_PREFIX = '@[r:';
const PULL_REQUEST_TOKEN_PREFIX = '@[p:';
const MAX_MENTIONS = 64;

export function expandComposerMentions(
  value: string,
  workspace?: string | null,
  authority?: string | null,
): { text?: string; error?: string } {
  if (!hasComposerTokens(value)) return { text: value };
  const encodedCount = value.split(TOKEN_PREFIX).length - 1;
  if (encodedCount > MAX_MENTIONS)
    return {
      error: `A prompt can include at most ${MAX_MENTIONS} file mentions.`,
    };
  const mentions = parseComposerMentions(value);
  if (encodedCount !== mentions.length)
    return {
      error:
        'A saved file mention is damaged. Remove its visible token and select the file again.',
    };
  if (
    mentions.some(
      (mention) =>
        !workspace ||
        !authority ||
        mention.workspace !== workspace ||
        mention.authority !== authority,
    )
  )
    return {
      error:
        'A file mention belongs to a different Station or workspace. Remove it or return to that scope before sending.',
    };
  const encodedReferenceCount = value.split(REFERENCE_TOKEN_PREFIX).length - 1;
  const references = parseComposerSessionReferences(value);
  if (encodedReferenceCount !== references.length)
    return {
      error:
        'A saved conversation reference is damaged. Remove its visible token and select the conversation again.',
    };
  if (
    references.some(
      (reference) => !authority || reference.authority !== authority,
    )
  )
    return {
      error:
        'A conversation reference belongs to a different Station access scope. Remove it or return to that scope before sending.',
    };
  const encodedPullRequestCount =
    value.split(PULL_REQUEST_TOKEN_PREFIX).length - 1;
  if (encodedPullRequestCount > MAX_PULL_REQUEST_REFERENCES)
    return {
      error: `A message can reference at most ${MAX_PULL_REQUEST_REFERENCES} pull requests.`,
    };
  const pullRequests = parseComposerPullRequestReferences(value);
  if (encodedPullRequestCount !== pullRequests.length)
    return {
      error:
        'A saved pull request reference is damaged. Remove its visible token and choose the pull request again.',
    };
  const resolvedWorkspace = workspace as string;
  let cursor = 0;
  let text = '';
  const tokens = [
    ...mentions.map((mention) => ({
      kind: 'mention' as const,
      token: mention,
    })),
    ...references.map((reference) => ({
      kind: 'reference' as const,
      token: reference,
    })),
    ...pullRequests.map((pullRequest) => ({
      kind: 'pull-request' as const,
      token: pullRequest,
    })),
  ].sort((a, b) => a.token.canonicalStart - b.token.canonicalStart);
  for (const item of tokens) {
    if (item.kind === 'pull-request') {
      // A forge link is public identity; it needs no Station scope check.
      text += value.slice(cursor, item.token.canonicalStart);
      text += pullRequestReferenceMarkdown(item.token);
      cursor = item.token.canonicalEnd;
      continue;
    }
    if (item.kind === 'reference') {
      const reference = item.token;
      text += value.slice(cursor, reference.canonicalStart);
      text += `[${safeSessionReferenceLabel(reference.label)}](${canonicalSessionReferenceUrl(reference.conversationId)})`;
      cursor = reference.canonicalEnd;
      continue;
    }
    const mention = item.token;
    const parts = mention.path.split(/[\\/]/u);
    if (
      mention.path.startsWith('/') ||
      /^[A-Za-z]:[\\/]/u.test(mention.path) ||
      parts.some((part) => part === '..' || part.includes('\0'))
    )
      return {
        error:
          'A file mention no longer has a safe project-relative path. Remove it and select the file again.',
      };
    const separator = resolvedWorkspace.includes('\\') ? '\\' : '/';
    const fullPath = `${resolvedWorkspace.replace(/[\\/]+$/u, '')}${separator}${mention.path.replaceAll(/[\\/]/gu, separator)}`;
    text += value.slice(cursor, mention.canonicalStart);
    text += `@${JSON.stringify(fullPath)}`;
    cursor = mention.canonicalEnd;
  }
  return {
    text:
      text +
      value.slice(cursor) +
      sessionReferenceReadInstruction(
        references.map((reference) => reference.conversationId),
      ),
  };
}

/**
 * The draft with a citation's anchor at the composer's caret, and the
 * display offset just after it. The caret counts only while the textarea
 * shows this draft (`shown`); otherwise the anchor goes at the end. Loaded
 * with the rest of the send-time token code, not at startup.
 */
export function insertCitationAnchor(
  value: string,
  composer: { shown: string; caret: number } | null,
  citation: { id: string; text: string },
): { value: string; caretAfter: number | null } {
  const anchors = parseComposerCitationAnchors(value);
  if (anchors.length >= MAX_COMPOSER_CITATIONS)
    throw new StationUiError(
      `A reply can cite at most ${MAX_COMPOSER_CITATIONS} passages. Remove one to add another.`,
    );
  const display = composerDisplayValue(value);
  const caret = composer?.shown === display ? composer.caret : display.length;
  const next = insertComposerCitationAnchor(value, caret, {
    label: citationLabel(citation.text, new Set(anchors.map((a) => a.label))),
    citationId: citation.id,
  });
  return {
    value: next,
    caretAfter: citationAnchorDisplayEnd(next, citation.id),
  };
}
