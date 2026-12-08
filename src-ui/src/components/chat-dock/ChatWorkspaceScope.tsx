import { INBOX_SCOPE_CURRENT_PROJECT } from '@kontourai/station-contracts/device-settings';
import type { useInboxScope } from './InboxScopeFilter';

export type ChatWorkspaceScopeProps = Pick<
  ReturnType<typeof useInboxScope>,
  'value' | 'followPageHidden' | 'onChange'
>;

export function ChatWorkspaceScope({
  value,
  followPageHidden,
  onChange,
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
    </fieldset>
  );
}
