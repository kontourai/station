import type { ComponentProps } from 'react';
import { LazyBoundary } from '../LazyBoundary';
import { LinkedPullRequestMark } from '../pull-requests/LinkedPullRequestMark';

const load = () =>
  import('./InboxLinkedPullRequest').then(({ InboxLinkedPullRequest }) => ({
    default: InboxLinkedPullRequest,
  }));

/** Only rows with linked work need the pull request picker and pane controls. */
export function LazyInboxLinkedPullRequest(
  props: ComponentProps<
    typeof import('./InboxLinkedPullRequest').InboxLinkedPullRequest
  >,
) {
  const primary = props.links[0];
  if (!primary) return null;
  return (
    <LazyBoundary
      load={load}
      shareAcrossMounts
      componentProps={props}
      pending={
        <span
          className="inbox-row__pull-request"
          data-visual=""
          aria-busy="true"
        >
          <LinkedPullRequestMark
            link={primary}
            extra={props.links.length - 1}
          />
        </span>
      }
      unavailable={(action) => (
        <span className="inbox-row__pull-request">
          <button
            className="inbox-row__chip"
            type="button"
            onClick={action.onClick}
          >
            {action.needs ? action.label : 'Retry PR'}
          </button>
        </span>
      )}
    />
  );
}
