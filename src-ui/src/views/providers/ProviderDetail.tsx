import {
  useAgentsQuery,
  useEngineConnectionsQuery,
  useGlobalKnowledgeStatusQuery,
} from '@kontourai/station-sdk';
import type { ReactNode } from 'react';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { PageCallout, PageCalloutStack } from '../../components/PageCallout';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { useCustomizeDetailHeader } from '../CustomizeSectionFrame';
import type { ProviderConnection } from '../provider-settings/types';
import { ProviderPage } from './ProviderPage';

const NOT_FOUND_HEADER = { title: 'Provider' } as const;

/**
 * The route's provider page and its three other states: waiting for the
 * provider, unable to read it, and a provider that is not there (deleted
 * elsewhere, or a stale link). Each is drawn in the page's own frame.
 *
 * "Not there" is only ever drawn when `gone` is true, which the caller sets
 * from a read of the provider by its id that answered 404. A provider missing
 * from a list says nothing, so no row and no answer yet is still waiting.
 */
export function ProviderDetail({
  provider,
  loading,
  loadError,
  gone,
  onReload,
  advanced,
  onRetryCheck,
  retrying,
  retryError,
  onDelete,
  deleting,
  deleteError,
  onSettleDelete,
  settlingDelete,
}: {
  provider: ProviderConnection | undefined;
  loading: boolean;
  loadError: unknown;
  /** The provider was read by its id and the Station holds no such id. */
  gone: boolean;
  onReload: () => void;
  advanced: ReactNode;
  onRetryCheck: () => void;
  retrying: boolean;
  /** A check Station could not run at all, in words. */
  retryError: string | null;
  onDelete: () => void;
  deleting: boolean;
  /** A delete that did not remove the provider, said where it was chosen. */
  deleteError: { words: string; unconfirmed: boolean } | null;
  /** Reads the provider by its id again to settle an unconfirmed delete. */
  onSettleDelete: () => void;
  settlingDelete: boolean;
}) {
  const engines = useEngineConnectionsQuery();
  const agents = useAgentsQuery();
  const knowledge = useGlobalKnowledgeStatusQuery();
  // A delete's result is the person's own action's answer: it is drawn whatever
  // the saved list says about the provider.
  const deleteResult = deleteError && (
    <PageCallout
      calloutId="provider-delete-result"
      tone="error"
      role="alert"
      ariaLabel={
        deleteError.unconfirmed
          ? 'The delete could not be confirmed'
          : 'The provider was not deleted'
      }
      action={
        deleteError.unconfirmed ? (
          <Button size="sm" disabled={settlingDelete} onClick={onSettleDelete}>
            Refresh
          </Button>
        ) : undefined
      }
    >
      {deleteError.words}
    </PageCallout>
  );
  if (!provider)
    return (
      <>
        {deleteResult && <PageCalloutStack>{deleteResult}</PageCalloutStack>}
        <ProviderMissing {...{ loading, loadError, gone, onReload }} />
      </>
    );
  return (
    <>
      <PageCalloutStack>
        {retryError && (
          <PageCallout
            calloutId="provider-check-error"
            tone="error"
            role="alert"
            ariaLabel="The check could not run"
            title="The check could not run"
          >
            {retryError}
          </PageCallout>
        )}
        {deleteResult}
      </PageCalloutStack>
      <ProviderPage
        provider={provider}
        engines={engines.data ?? []}
        agents={agents.data ?? []}
        searchesWithIt={knowledge.data?.embedding?.id === provider.id}
        advanced={advanced}
        onRetryCheck={onRetryCheck}
        retrying={retrying}
        onDelete={onDelete}
        deleting={deleting}
      />
    </>
  );
}

function ProviderMissing({
  loading,
  loadError,
  gone,
  onReload,
}: {
  loading: boolean;
  loadError: unknown;
  gone: boolean;
  onReload: () => void;
}) {
  useCustomizeDetailHeader(NOT_FOUND_HEADER);
  if (loading || (!loadError && !gone))
    return <SkeletonList count={2} label="Loading provider" withIcon={false} />;
  if (loadError && !gone)
    return (
      <ErrorState
        variant="compact"
        title="Couldn't read this provider"
        description="Station could not read this provider."
        action={
          <Button size="sm" onClick={onReload}>
            Retry
          </Button>
        }
      />
    );
  return (
    <Empty
      variant="compact"
      label="This provider isn't here"
      description="It may have been deleted on another device."
      action={
        <InlineLink to="/customize/providers">Back to Providers</InlineLink>
      }
    />
  );
}
