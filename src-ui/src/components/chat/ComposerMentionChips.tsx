import {
  type ComposerToken,
  isPullRequestReferenceToken,
} from './composer-mentions';

function chipText(token: ComposerToken) {
  if (isPullRequestReferenceToken(token))
    return {
      kind: 'pull-request',
      glyph: '#',
      label: token.title ? `${token.label} ${token.title}` : token.label,
      title: `${token.repository.owner}/${token.repository.name}#${token.label}${token.title ? ` ${token.title}` : ''}`,
      removeLabel: `Remove pull request reference #${token.label}`,
    };
  if ('path' in token)
    return {
      kind: 'mention',
      glyph: token.type === 'directory' ? '▸' : '@',
      label: token.label,
      title: token.path,
      removeLabel: `Remove ${token.type} mention ${token.path}`,
    };
  return {
    kind: 'reference',
    glyph: '↗',
    label: token.label,
    title: token.label,
    removeLabel: `Remove conversation reference ${token.label}`,
  };
}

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
  return (
    <ul className="composer-mentions" aria-label="Composer references">
      {tokens.map((token) => {
        const chip = chipText(token);
        return (
          <li key={`${chip.kind}:${token.canonicalStart}`}>
            <button
              type="button"
              className="composer-mentions__chip"
              title={chip.title}
              aria-label={chip.removeLabel}
              onClick={() => {
                onChange(
                  `${value.slice(0, token.canonicalStart)}${value.slice(token.canonicalEnd)}`,
                );
                onFocusInput();
              }}
            >
              <span aria-hidden="true">{chip.glyph}</span>
              {chip.label}
              <span aria-hidden="true">×</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
