import { INBOX_SCOPE_CURRENT_PROJECT } from '@kontourai/station-contracts/device-settings';
import type { useInboxScope } from './InboxScopeFilter';

export type ChatWorkspaceScopeProps = Pick<
  ReturnType<typeof useInboxScope>,
  'value' | 'followPageHidden' | 'onChange' | 'options'
>;

export function ChatWorkspaceScope({
  value,
  followPageHidden,
  onChange,
  options,
}: ChatWorkspaceScopeProps) {
  const followsProject =
    value === INBOX_SCOPE_CURRENT_PROJECT && !followPageHidden;
  return (
    <fieldset className="chat-workspace-scope-actions" aria-label="Chat scope">
      <button
        type="button"
        aria-pressed={
          value === 'all' ||
          (followPageHidden && value === INBOX_SCOPE_CURRENT_PROJECT)
        }
        onClick={() => onChange('all')}
      >
        All
      </button>
      <button
        type="button"
        aria-pressed={followsProject}
        disabled={followPageHidden}
        onClick={() => onChange(INBOX_SCOPE_CURRENT_PROJECT)}
      >
        This project
      </button>
      {value !== 'all' && value !== INBOX_SCOPE_CURRENT_PROJECT && (
        <button
          type="button"
          aria-pressed="true"
          onClick={() => onChange(value)}
        >
          {options.get(value)}
        </button>
      )}
    </fieldset>
  );
}
