import { pullRequestWording } from '@kontourai/station-contracts/conversation-pull-request-links';
import type { SavedCitation } from '../../utils/citations';
import { AgentSessionLink } from './agent-message/AgentSessionLink';
import {
  CHAT_REFERENCE_GLYPH,
  CITATION_GLYPH,
  type ComposerToken,
  isCitationAnchorToken,
  isPullRequestReferenceToken,
  removeComposerToken,
} from './composer-mentions';
import './ComposerMentionChips.css';

/**
 * The draft's file mentions, pull request references and chat references as
 * chips. A file or pull request chip removes its token when tapped. A chat chip (#6606) opens the chat it names, and
 * its own × removes the reference, so looking at a chat never drops it.
 */
export function ComposerMentionChips({
  value,
  onChange,
  onFocusInput,
  tokens,
  citations,
  onOpenCitation,
}: {
  value: string;
  onChange: (value: string) => void;
  onFocusInput: () => void;
  tokens: ComposerToken[];
  /** The draft's saved citations by id, for the chips their anchors show. */
  citations?: ReadonlyMap<string, SavedCitation>;
  onOpenCitation?: (citationId: string) => void;
}) {
  const remove = (token: ComposerToken) => {
    onChange(removeComposerToken(value, token));
    onFocusInput();
  };
  return (
    <ul className="composer-mentions" aria-label="Composer references">
      {tokens.map((token) => {
        if (isCitationAnchorToken(token)) {
          const citation = citations?.get(token.citationId);
          // The draft shows only the anchor's number; its chip shows the words.
          const words = citation?.text.replace(/\s+/gu, ' ').trim();
          const name = `${token.label}${words ? ` “${words}”` : ''}`;
          return (
            <li
              key={`citation:${token.canonicalStart}`}
              className="composer-mentions__reference composer-mentions__citation"
            >
              <button
                type="button"
                className="composer-mentions__chip composer-mentions__open"
                title={citation?.text}
                aria-label={
                  citation
                    ? `Quote ${name}${citation.comment ? ', with a comment' : ''}. Open`
                    : `Quote ${name} lost its source`
                }
                disabled={!citation || !onOpenCitation}
                onClick={() => onOpenCitation?.(token.citationId)}
              >
                <span aria-hidden="true">
                  {CITATION_GLYPH}
                  {token.label}
                </span>
                <span className="composer-mentions__name">{words}</span>
                {citation?.comment && (
                  <span className="composer-mentions__note" aria-hidden="true">
                    · note
                  </span>
                )}
              </button>
              <button
                type="button"
                className="composer-mentions__remove"
                aria-label={`Remove quote ${name}`}
                onClick={() => remove(token)}
              >
                <span aria-hidden="true">×</span>
              </button>
            </li>
          );
        }
        if (isPullRequestReferenceToken(token) || 'path' in token) {
          const wording = isPullRequestReferenceToken(token)
            ? pullRequestWording({ provider: token.provider, ref: token.label })
            : undefined;
          const chip = isPullRequestReferenceToken(token)
            ? {
                kind: 'pull-request',
                // The number carries its forge's mark: `#42`, or `!42` on GitLab.
                glyph: null,
                label: token.title
                  ? `${wording?.reference} ${token.title}`
                  : wording?.reference,
                title: `${token.repository.owner}/${token.repository.name}${wording?.reference}${token.title ? ` ${token.title}` : ''}`,
                removeLabel: `Remove ${wording?.noun} reference ${wording?.reference}`,
              }
            : {
                kind: 'mention',
                glyph: token.type === 'directory' ? '▸' : '@',
                label: token.label,
                title: token.path,
                removeLabel: `Remove ${token.type} mention ${token.path}`,
              };
          return (
            <li key={`${chip.kind}:${token.canonicalStart}`}>
              <button
                type="button"
                className="composer-mentions__chip"
                title={chip.title}
                aria-label={chip.removeLabel}
                onClick={() => remove(token)}
              >
                {chip.glyph ? (
                  <span aria-hidden="true">{chip.glyph}</span>
                ) : null}
                {chip.label}
                <span aria-hidden="true">×</span>
              </button>
            </li>
          );
        }
        return (
          <li
            key={`reference:${token.canonicalStart}`}
            className="composer-mentions__reference"
          >
            <AgentSessionLink
              sessionId={token.conversationId}
              className="composer-mentions__chip composer-mentions__open"
              label={`Open chat ${token.label}`}
            >
              <span aria-hidden="true">{CHAT_REFERENCE_GLYPH}</span>
              <span className="composer-mentions__name">{token.label}</span>
            </AgentSessionLink>
            <button
              type="button"
              className="composer-mentions__remove"
              aria-label={`Remove chat ${token.label}`}
              onClick={() => remove(token)}
            >
              <span aria-hidden="true">×</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
