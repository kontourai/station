import { toolRequestInstance } from '@kontourai/station-contracts/attention-request-instance';
import type {
  ToolAccessRequest,
  ToolLibrarySource,
} from '@kontourai/station-contracts/tool-library';
import {
  useOwnToolAccess,
  useToolLibrary,
  useToolLibraryChange,
  useToolRequests,
} from '@kontourai/station-sdk/tool-library';
import { type MouseEvent, useState } from 'react';
import { useRecordInboxDecision } from '../../hooks/useRecordInboxDecision';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import {
  isPlainLeftClick,
  navigateToAttentionTarget,
} from '../../utils/attentionOpen';
import { describeStationFailure } from '../../utils/stationFailure';
import { useToolLibraryClient } from '../../views/agent-editor/ToolLibraryContext';
import { useAway, WhileAway } from '../attention/station-away';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { DisclosureToggle } from '../DisclosureToggle';
import { inItsPlace, latePart } from '../LazyBoundary';
import { PageHeaderScope } from '../page-frame';
import { SkeletonList } from '../state';
import './ToolRequestsPanel.css';

const Registry = latePart(
  () =>
    import('../../views/RegistryView').then((module) => ({
      default: module.RegistryView,
    })),
  inItsPlace('the tool library', <SkeletonList count={2} />),
);

const isOpen = ({ status }: ToolAccessRequest) =>
  status === 'pending' || status === 'setting-up' || status === 'failed';

/**
 * What stands between a request and its tool. Nothing is fetched, turned on
 * or started from here: that happens on the tool's own page, which shows what
 * it runs first.
 */
function requestedToolState(
  request: ToolAccessRequest,
  source: ToolLibrarySource | undefined,
): { text: string; ready?: true; review?: 'dialog' | string } {
  const page = `/customize/tools/${encodeURIComponent(request.sourceId)}`;
  if (!source) return { text: 'Its catalog no longer lists it.' };
  if (!source.installed)
    return {
      text: 'Not on this Station yet. You see what it runs before it is added.',
      review:
        source.kind === 'plugin'
          ? 'dialog'
          : `/customize/tools/new?${new URLSearchParams({ from: 'list', add: source.id })}`,
    };
  if (!source.enabled)
    return {
      text: 'On this Station, but turned off or not set up.',
      review: source.kind === 'plugin' ? 'dialog' : page,
    };
  if (!source.permitted)
    return {
      text: `On this Station, but not open to ${request.projectName}.`,
      review: page,
    };
  return {
    text: 'On this Station already. Every Project may use it, unless its owner limits tools.',
    ready: true,
    review: page,
  };
}

/** What the tool brings, for the person who wants to know before answering. */
function ToolFacts({ source }: { source: ToolLibrarySource }) {
  const names = source.tools.filter((tool) => !tool.disabled);
  const reading = names.filter((tool) => tool.readOnly === true).length;
  const changing = names.filter((tool) => tool.readOnly === false).length;
  const unknown = names.length - reading - changing;
  return (
    <dl className="tool-requests-panel__facts">
      <dt>From</dt>
      <dd>{source.from}</dd>
      <dt>Tools</dt>
      <dd>
        {names.length === 0
          ? 'Known once it is added and checked'
          : [
              reading && `${reading} only read`,
              changing && `${changing} can change things`,
              unknown && `${unknown} without a word on that`,
            ]
              .filter(Boolean)
              .join(', ')}
        {names.length > 0 && (
          <ul>
            {names.map((tool) => (
              <li key={tool.name}>{tool.title || tool.name}</li>
            ))}
          </ul>
        )}
      </dd>
      {source.personalAccount && (
        <>
          <dt>Account</dt>
          <dd>Each person signs in with their own</dd>
        </>
      )}
      <dt>For how long</dt>
      <dd>Until you turn it off</dd>
    </dl>
  );
}

function ToolRequest({
  request,
  principalId,
  heading,
  onLeave,
}: {
  request: ToolAccessRequest;
  principalId: string;
  /** Says whose request it is, where no card around it does. */
  heading: boolean;
  onLeave?: () => void;
}) {
  const recordDecision = useRecordInboxDecision();
  const client = useToolLibraryClient();
  const library = useToolLibrary(client, request.projectSlug);
  const change = useToolLibraryChange(client);
  const away = useAway();
  const [details, setDetails] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const source = library.data?.sources.find(
    (row) => row.id === request.sourceId && row.kind === request.sourceKind,
  );
  const state = library.data && requestedToolState(request, source);
  const follow = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!state?.review || !isPlainLeftClick(event)) return;
    event.preventDefault();
    navigateToAttentionTarget(state.review);
    onLeave?.();
  };
  async function act(action: 'complete' | 'decline') {
    const record = recordDecision(
      toolRequestInstance(request.id),
      action === 'decline'
        ? 'Declined.'
        : `${request.requesterName} can add it now.`,
    );
    const result = await change.mutateAsync({
      path: `/requests/${encodeURIComponent(request.id)}/${action}`,
      body: { expectedActor: principalId },
    });
    if (
      action === 'decline' ||
      (result &&
        typeof result === 'object' &&
        'status' in result &&
        result.status === 'available')
    )
      record();
  }
  return (
    <div className="tool-requests-panel__request">
      {heading && (
        <>
          <strong>{request.sourceName}</strong>
          <small>
            {request.requesterName} · {request.projectName}
          </small>
        </>
      )}
      <p className="tool-requests-panel__state" role="status">
        {state?.text ??
          (library.isError
            ? describeStationFailure(library.error).body
            : 'Looking it up…')}
      </p>
      {details && source && <ToolFacts source={source} />}
      <div className="tool-requests-panel__actions">
        {source && (
          <DisclosureToggle
            className="tool-requests-panel__details"
            expanded={details}
            onToggle={() => setDetails(!details)}
          >
            Details
          </DisclosureToggle>
        )}
        <WhileAway away={away} className="tool-requests-panel__answer">
          {state?.ready ? (
            // Declining would leave the tool open, so the other answer is to
            // turn it off, where that is done.
            <a
              className="button button--link"
              href={state.review}
              aria-label="Turn it off… in Tools"
              onClick={follow}
            >
              Turn it off…
            </a>
          ) : (
            <Button
              disabled={away || change.isPending}
              onClick={() => void act('decline').catch(() => {})}
            >
              Decline
            </Button>
          )}
          {state?.ready ? (
            <Button
              variant="primary"
              data-allows=""
              disabled={away}
              pending={change.isPending}
              onClick={() => void act('complete').catch(() => {})}
            >
              {/* Named above; a long name here would need a second row. */}
              Let them add it
            </Button>
          ) : state?.review === 'dialog' ? (
            <Button variant="primary" onClick={() => setReviewing(true)}>
              Review and add…
            </Button>
          ) : (
            state?.review && (
              <a
                className="button button--primary"
                href={state.review}
                onClick={follow}
              >
                {source?.installed ? 'Open its settings' : 'Review and add…'}
              </a>
            )
          )}
        </WhileAway>
      </div>
      {change.isError && (
        <p role="alert">{describeStationFailure(change.error).body}</p>
      )}
      {reviewing && (
        <Dialog
          title={`Add ${request.sourceName}`}
          closeLabel="Close tool setup"
          onClose={() => setReviewing(false)}
          size="lg"
        >
          <PageHeaderScope>
            <Registry
              initialTab="plugins"
              toolPicker
              installTarget={request.sourceId}
              onInstalled={() => {
                void act('complete')
                  .catch(() => {})
                  .finally(() => setReviewing(false));
              }}
            />
          </PageHeaderScope>
        </Dialog>
      )}
    </div>
  );
}

export function ToolRequestsPanel({
  requestId,
  onLeave,
}: {
  requestId?: string;
  onLeave?: () => void;
}) {
  const client = useToolLibraryClient();
  const access = useOwnToolAccess(client);
  const operator = access.data?.station.operator === true;
  const requests = useToolRequests(client, undefined, operator);
  useDecisionSurface(
    'tool-requests-panel',
    operator && (requests.data?.some(isOpen) ?? false),
  );
  if (!access.data || !operator) return null;
  const pending =
    requests.data?.filter(
      (request) => isOpen(request) && (!requestId || request.id === requestId),
    ) ?? [];
  return (
    <section aria-label="Tool requests" className="tool-requests-panel">
      {requests.isError && <p role="alert">Tool requests unavailable.</p>}
      {!requestId && pending.length > 0 && <h2>Tool requests</h2>}
      {pending.map((request) => (
        <ToolRequest
          key={request.id}
          request={request}
          principalId={access.data.principalId}
          heading={!requestId}
          onLeave={onLeave}
        />
      ))}
    </section>
  );
}
