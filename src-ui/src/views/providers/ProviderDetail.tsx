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
 * providers, unable to read them, and a provider that is not there (deleted
 * elsewhere, or a stale link). Each is drawn in the page's own frame.
 */
export function ProviderDetail({
  provider,
  loading,
  loadError,
  onReload,
  advanced,
  onRetryCheck,
  retrying,
  retryError,
  onDelete,
  deleting,
  deleteError,
}: {
  provider: ProviderConnection | undefined;
  loading: boolean;
  loadError: unknown;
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
}) {
  const engines = useEngineConnectionsQuery();
  const agents = useAgentsQuery();
  const knowledge = useGlobalKnowledgeStatusQuery();
  if (!provider)
    return <ProviderMissing {...{ loading, loadError, onReload }} />;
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
        {deleteError && (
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
                <Button size="sm" onClick={onReload}>
                  Refresh
                </Button>
              ) : undefined
            }
          >
            {deleteError.words}
          </PageCallout>
        )}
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
  onReload,
}: {
  loading: boolean;
  loadError: unknown;
  onReload: () => void;
}) {
  useCustomizeDetailHeader(NOT_FOUND_HEADER);
  if (loading)
    return <SkeletonList count={2} label="Loading provider" withIcon={false} />;
  if (loadError)
    return (
      <ErrorState
        variant="compact"
        title="Couldn't read this provider"
        description="Station could not read its saved providers."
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
