import { Button } from '../components/Button';
import { useWarningVisibility } from '../components/notifications/hidden-warnings';
import { PageCallout } from '../components/PageCallout';

/**
 * The quiet "this is the cached pane catalog" marker (#2345). Shown when a
 * background refresh failed and the catalog kept its previous answer
 * (#2319), so what is on screen still works but may be out of date.
 */
interface RefreshNoticeProps {
  projectSlug?: string;
  retainedAt?: number;
  failure?: string;
  failed?: boolean;
  onRetry: () => void;
  retrying?: boolean;
}

export function WorkspacePaneCatalogRefreshNotice({
  projectSlug,
  retainedAt,
  failure,
  failed = true,
  ...actions
}: RefreshNoticeProps) {
  if (!projectSlug || !retainedAt)
    return failed ? <RefreshNotice {...actions} /> : null;
  return (
    <HideableRefreshNotice
      projectSlug={projectSlug}
      retainedAt={retainedAt}
      failure={failure}
      failed={failed}
      {...actions}
    />
  );
}

function HideableRefreshNotice({
  projectSlug,
  retainedAt,
  failure,
  failed,
  ...actions
}: RefreshNoticeProps) {
  const { hidden, onHide } = useWarningVisibility(
    `workspace-panes:${projectSlug}`,
    projectSlug && retainedAt
      ? failed
        ? {
            label: `Panes for ${projectSlug} could not be refreshed`,
            fingerprint: JSON.stringify([retainedAt, failure]),
          }
        : null
      : undefined,
  );
  return !failed || hidden ? null : (
    <RefreshNotice {...actions} onHide={onHide} />
  );
}

function RefreshNotice({
  onRetry,
  retrying = false,
  onHide,
}: Pick<RefreshNoticeProps, 'onRetry' | 'retrying'> & { onHide?: () => void }) {
  return (
    <>
      <PageCallout
        calloutId="workspace-pane-catalog-refresh-failed"
        tone="info"
        role="status"
        ariaLabel="Pane list not refreshed"
        action={
          <Button
            variant="ghost"
            tone="link"
            onClick={onRetry}
            pending={retrying}
          >
            Retry
          </Button>
        }
      >
        Couldn’t refresh the pane list. It may be out of date.
      </PageCallout>
      {onHide && (
        <Button variant="ghost" onClick={onHide}>
          Hide until it changes
        </Button>
      )}
    </>
  );
}
