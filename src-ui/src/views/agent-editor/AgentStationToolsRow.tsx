import type { AgentStationToolsView } from '@kontourai/station-contracts/agent';
import { useId, useState } from 'react';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { InlineLink } from '../../components/InlineLink';
import { PageRow } from '../../components/PageRow';
import { StatusChip } from '../../components/StatusChip';
import { Tag } from '../../components/Tag';

const BYTES = new Intl.NumberFormat('en');

/**
 * #6067: Station tools in an Agent's tool-server list. It is the row every
 * server gets, with the ordinary Choose tools and Remove actions. What it
 * says (status, reason, delivery, guidance) is the Station's own answer for
 * the form as it stands; nothing here works any of it out.
 */
export function AgentStationToolsRow({
  view,
  mobile,
  locked,
  stale,
  onChoose,
  onRemove,
}: {
  view: AgentStationToolsView;
  mobile: boolean;
  locked: boolean;
  /** The answer is for an earlier state of the form; a newer one is loading. */
  stale: boolean;
  onChoose: () => void;
  onRemove: () => void;
}) {
  const [details, setDetails] = useState(false);
  const [guidance, setGuidance] = useState(false);
  const detailsId = useId();
  const guidanceId = useId();
  const action = view.unavailable?.action;
  return (
    <PageRow
      className={mobile ? 'agent-page__tool-row--mobile' : undefined}
      title={view.label}
      tag={
        view.attachment === 'default' ? <Tag>Added by Station</Tag> : undefined
      }
      statusPlacement="label"
      status={
        <StatusChip tone={view.status.tone}>{view.status.label}</StatusChip>
      }
      description={
        view.unavailable && (
          <>
            {view.unavailable.message}
            {action?.kind === 'station-tools-setting' && (
              <>
                {' '}
                <InlineLink to="/settings?view=permissions&highlight=station-default-tools">
                  {action.label}
                </InlineLink>
              </>
            )}
            {/* An older Station still offers the preview switch. */}
            {action?.kind === 'feature-previews' && (
              <>
                {' '}
                <InlineLink to="/settings?view=feature-previews&highlight=feature-previews">
                  {action.label}
                </InlineLink>
              </>
            )}
          </>
        )
      }
    >
      <button
        type="button"
        className="inline-link agent-page__tool-action"
        disabled={locked}
        onClick={onChoose}
      >
        Choose tools
      </button>
      <button
        type="button"
        className="inline-link agent-page__tool-action"
        disabled={locked}
        aria-label={`Remove ${view.label}`}
        onClick={onRemove}
      >
        Remove
      </button>
      <DisclosureToggle
        className="agent-page__tool-details"
        expanded={details}
        controls={detailsId}
        onToggle={() => setDetails((open) => !open)}
      >
        Details
      </DisclosureToggle>
      {details && (
        <div
          id={detailsId}
          className="agent-page__station-detail"
          aria-busy={stale || undefined}
        >
          <dl className="agent-page__station-facts">
            {view.delivery && (
              <div>
                <dt>How it is delivered</dt>
                <dd>{view.delivery}</dd>
              </div>
            )}
            <div>
              <dt>Who gets it</dt>
              <dd>
                Chats you start. Chats another agent starts or delegates do not
                get these tools.
              </dd>
            </div>
            <div>
              <dt>What is left out</dt>
              <dd>
                Tools that manage agents, connections, Projects and plugins are
                not part of it.
              </dd>
            </div>
          </dl>
          <DisclosureToggle
            className="agent-page__tool-details"
            expanded={guidance}
            controls={guidanceId}
            onToggle={() => setGuidance((open) => !open)}
          >
            What Station tells the agent
          </DisclosureToggle>
          {guidance && (
            <div id={guidanceId} className="agent-page__station-guidance">
              {view.guidance ? (
                <>
                  <p className="editor-hint">
                    {view.guidance.delivery} {BYTES.format(view.guidance.bytes)}{' '}
                    bytes.
                  </p>
                  <pre>{view.guidance.text}</pre>
                </>
              ) : (
                <p className="editor-hint">
                  {view.guidanceOff ??
                    'Nothing, while these tools are unavailable.'}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </PageRow>
  );
}
