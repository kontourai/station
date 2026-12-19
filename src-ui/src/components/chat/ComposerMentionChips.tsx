import { pullRequestWording } from '@kontourai/station-contracts/conversation-pull-request-links';
import { AgentSessionLink } from './agent-message/AgentSessionLink';
import {
  CHAT_REFERENCE_GLYPH,
  type ComposerToken,
  isPullRequestReferenceToken,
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
}: {
  value: string;
  onChange: (value: string) => void;
  onFocusInput: () => void;
  tokens: ComposerToken[];
}) {
  const remove = (token: ComposerToken) => {
    onChange(
      `${value.slice(0, token.canonicalStart)}${value.slice(token.canonicalEnd)}`,
    );
    onFocusInput();
  };
  return (
    <ul className="composer-mentions" aria-label="Composer references">
      {tokens.map((token) => {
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
