import type {
  LayoutConfig,
  LayoutMetadata,
} from '@kontourai/station-contracts/layout';
import {
  usePersonalLayoutQuery,
  useProjectLayoutQuery,
} from '@kontourai/station-sdk';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { ErrorState, SkeletonBlock } from '../../components/state';
import './AppsLibrary.css';

export function hasSavedContent(layout: LayoutConfig) {
  return (
    layout.config.dashboard !== undefined ||
    layout.config.dashboardProposal !== undefined
  );
}

export function LayoutRecovery({ layout }: { layout: LayoutConfig }) {
  if (!hasSavedContent(layout)) return null;
  return (
    <section
      className="apps-library__form layout-recovery"
      aria-label="Saved content"
    >
      <strong>{layout.name}</strong>
      <InspectSavedContent
        key={layout.id}
        board={layout}
        listedBoard={layout}
      />
    </section>
  );
}

export function InspectSavedContent({
  board,
  listedBoard,
}: {
  board: LayoutMetadata;
  listedBoard?: LayoutMetadata;
}) {
  const [inspect, setInspect] = useState(false);
  return (
    <>
      <DisclosureToggle
        expanded={inspect}
        onToggle={() => setInspect(!inspect)}
      >
        Inspect saved content
      </DisclosureToggle>
      {inspect &&
        (listedBoard && matchesListing(board, listedBoard) ? (
          <SavedContent board={board} />
        ) : (
          <ChangedView />
        ))}
    </>
  );
}

function matchesListing(board: LayoutMetadata, current: LayoutMetadata) {
  return (
    current.id === board.id &&
    current.slug === board.slug &&
    current.subject?.projectSlug === board.subject?.projectSlug &&
    (board.projectSlug !== undefined
      ? current.projectSlug === board.projectSlug
      : current.owner?.kind === 'principal' &&
        board.owner?.kind === 'principal' &&
        current.owner.principal.id === board.owner.principal.id)
  );
}

function ChangedView() {
  return (
    <ErrorState
      variant="compact"
      title="This view changed"
      description="Reopen this view to check your access."
    />
  );
}

// Reauthorize on each open. A failed refresh can still leave a previous
// principal's or a now-hidden Project's content in the query cache.
function SavedContent({ board }: { board: LayoutMetadata }) {
  const options = {
    refetchOnMount: 'always',
    retry: false,
    refetchInterval: 10000,
    cancelWhenInactive: true,
  } as const;
  const personal = usePersonalLayoutQuery(
    board.projectSlug ? undefined : board.slug,
    options,
  );
  const project = useProjectLayoutQuery(
    board.projectSlug,
    board.projectSlug ? board.slug : undefined,
    options,
  );
  const query = board.projectSlug ? project : personal;
  if (query.isPaused || query.isError) {
    return (
      <ErrorState
        variant="compact"
        title="Could not read saved content"
        description="Check your connection and access to this view."
        action={
          <Button type="button" onClick={() => void query.refetch()}>
            Retry
          </Button>
        }
      />
    );
  }
  if (!query.isFetchedAfterMount || !query.data)
    return <SkeletonBlock count={2} label="Reading saved content" />;
  const layout = query.data;
  if (!matchesListing(board, layout)) return <ChangedView />;
  const { dashboard, dashboardProposal } = layout.config;
  if (dashboard === undefined && dashboardProposal === undefined)
    return <p>This view has no saved dashboard or pending proposal.</p>;
  return (
    <>
      <p>
        Copy the JSON to keep notes, links and filters. Live results are
        excluded.
      </p>
      {dashboard !== undefined && (
        <label>
          Saved dashboard
          <textarea
            readOnly
            rows={6}
            value={JSON.stringify(dashboard, null, 2)}
          />
        </label>
      )}
      {dashboardProposal !== undefined && (
        <label>
          Unpublished proposal
          <textarea
            readOnly
            rows={6}
            value={JSON.stringify(dashboardProposal, null, 2)}
          />
        </label>
      )}
    </>
  );
}
