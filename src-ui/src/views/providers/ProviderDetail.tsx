import {
  useAgentsQuery,
  useEngineConnectionsQuery,
  useGlobalKnowledgeStatusQuery,
} from '@kontourai/station-sdk';
import type { ReactNode } from 'react';
import { getPathForView } from '../../app-shell/routing';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { PageCallout, PageCalloutStack } from '../../components/PageCallout';
import {
  describeReadFailure,
  Empty,
  ErrorState,
  SkeletonList,
} from '../../components/state';
import { describeStationFailure } from '../../utils/stationFailure';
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
  elsewhere,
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
  /**
   * The id is held by something that is not a provider: an engine (named by its
   * id, so the link reaches its own page) or another kind of connection.
   */
  elsewhere?: { engineId: string } | 'other' | null;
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
        <ProviderMissing
          {...{ loading, loadError, gone, onReload }}
          elsewhere={elsewhere ?? null}
        />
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

/**
 * Why the provider could not be read. Nothing was sent, so a refused read
 * (403) says who refused rather than calling it a message. Every other failure,
 * and a 403 that carries its own copy, keeps the shared sentence. This page
 * reads the Station it is open on, so the Station is named as "Station".
 */
function describeProviderReadFailure(error: unknown): string {
  const failure = describeStationFailure(error);
  const status =
    error instanceof Error && 'status' in error ? error.status : undefined;
  // Only the permission-refusal branch asks to reconnect; a 403 with its own
  // domain or application copy takes another branch and keeps that copy.
  if (status === 403 && failure.recovery === 'reconnect')
    return 'Station refused this device access.';
  return describeReadFailure(error);
}

function ProviderMissing({
  loading,
  loadError,
  gone,
  elsewhere,
  onReload,
}: {
  loading: boolean;
  loadError: unknown;
  gone: boolean;
  elsewhere: { engineId: string } | 'other' | null;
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
        description={describeProviderReadFailure(loadError)}
        action={
          // A refusal (sign-in, permission) is not helped by asking again.
          describeStationFailure(loadError).retryable !== false ? (
            <Button size="sm" onClick={onReload}>
              Retry
            </Button>
          ) : undefined
        }
      />
    );
  return (
    <Empty
      variant="compact"
      label="This provider isn't here"
      description={
        elsewhere && elsewhere !== 'other'
          ? 'That address is an engine, not a provider.'
          : elsewhere === 'other'
            ? "That address isn't a model provider."
            : 'It may have been deleted on another device.'
      }
      action={
        elsewhere && elsewhere !== 'other' ? (
          <InlineLink
            to={
              getPathForView({
                type: 'connections-engine-edit',
                id: elsewhere.engineId,
              }) ?? '/customize/engines'
            }
          >
            Open it in Engines
          </InlineLink>
        ) : (
          <InlineLink to="/customize/providers">Back to Providers</InlineLink>
        )
      }
    />
  );
}
