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
  projectName?: string;
  retainedAt?: number;
  failure?: string;
  failed?: boolean;
  onRetry: () => void;
  retrying?: boolean;
}

export function WorkspacePaneCatalogRefreshNotice({
  projectSlug,
  projectName,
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
      projectName={projectName}
      retainedAt={retainedAt}
      failure={failure}
      failed={failed}
      {...actions}
    />
  );
}

function HideableRefreshNotice({
  projectSlug,
  projectName,
  retainedAt,
  failure,
  failed,
  ...actions
}: RefreshNoticeProps) {
  const { hidden, onHide } = useWarningVisibility(
    `workspace-panes:${projectSlug}`,
    projectSlug && projectName && retainedAt
      ? failed
        ? {
            label: `Panes for ${projectName} could not be refreshed`,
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
    <PageCallout
      calloutId="workspace-pane-catalog-refresh-failed"
      tone="info"
      role="status"
      ariaLabel="Pane list not refreshed"
      action={
        onHide && (
          <Button variant="ghost" tone="link" onClick={onHide}>
            Hide until it changes
          </Button>
        )
      }
    >
      <p>Couldn’t refresh the pane list. It may be out of date.</p>
      <Button variant="ghost" tone="link" onClick={onRetry} pending={retrying}>
        Retry
      </Button>
    </PageCallout>
  );
}
