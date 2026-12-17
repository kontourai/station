import { AgentSessionLink } from './agent-message/AgentSessionLink';
import { CHAT_REFERENCE_GLYPH, type ComposerToken } from './composer-mentions';

/**
 * The draft's file mentions and chat references as chips. A file chip removes
 * its mention when tapped. A chat chip (#6606) opens the chat it names, and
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
        if ('path' in token)
          return (
            <li key={`mention:${token.canonicalStart}`}>
              <button
                type="button"
                className="composer-mentions__chip"
                title={token.path}
                aria-label={`Remove ${token.type} mention ${token.path}`}
                onClick={() => remove(token)}
              >
                <span aria-hidden="true">
                  {token.type === 'directory' ? '▸' : '@'}
                </span>
                {token.label}
                <span aria-hidden="true">×</span>
              </button>
            </li>
          );
        return (
          <li
            key={`reference:${token.canonicalStart}`}
            className="composer-mentions__reference"
          >
            <AgentSessionLink
              sessionId={token.conversationId}
              className="composer-mentions__chip composer-mentions__chip--chat"
              label={`Open chat ${token.label}`}
            >
              <span aria-hidden="true">{CHAT_REFERENCE_GLYPH}</span>
              <span className="composer-mentions__name">
                {token.label}
              </span>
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
