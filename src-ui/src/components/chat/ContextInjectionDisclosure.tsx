import type {
  TurnProvenanceContextInjection,
  TurnProvenanceStationInstructions,
} from '@kontourai/station-contracts/turn-provenance-context';
import { useId, useState } from 'react';
import { useNavigationOptional } from '../../contexts/NavigationContext';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import {
  ArrowDownGlyph,
  ArrowRightGlyph,
  FolderGlyph,
  LockGlyph,
} from '../icons/Glyph';
import './ContextInjectionDisclosure.css';

interface ContextBlock {
  kind: string;
  detail?: string;
  approxTokens?: number;
}

export interface ContextInjectionDisclosureProps {
  contextInjection: TurnProvenanceContextInjection;
}

/**
 * Derive the visible rows from the dispatch-time receipt. A present contract
 * block produces exactly one row; absent blocks produce nothing (#236 item 2).
 */
function contextBlocks(record: TurnProvenanceContextInjection): ContextBlock[] {
  const blocks: ContextBlock[] = [];
  if (record.projectBrief) {
    blocks.push({
      kind: 'Project brief',
      approxTokens: record.projectBrief.approxTokens,
    });
  }
  if (record.projectMemory) {
    const { entries, approxTokens } = record.projectMemory;
    blocks.push({
      kind: 'Project memory',
      detail: `${entries} ${entries === 1 ? 'note title' : 'note titles'}, as background`,
      approxTokens,
    });
  }
  if (record.knowledge) {
    const { chunkCount, sources, omittedSources, approxTokens } =
      record.knowledge;
    const sourceNames = sources.join(', ');
    const sourceDetail =
      omittedSources > 0
        ? `${sourceNames}${sourceNames ? ' — ' : ''}and ${omittedSources} more`
        : sourceNames;
    blocks.push({
      kind: 'Project knowledge',
      detail: `${chunkCount} chunk${chunkCount === 1 ? '' : 's'}${sourceDetail ? ` from ${sourceDetail}` : ''}`,
      approxTokens,
    });
  }
  if (record.projectRules) {
    blocks.push({
      kind: 'Project rules',
      approxTokens: record.projectRules.approxTokens,
    });
  }
  if (record.guidelines) {
    const { reinforce, avoid, approxTokens } = record.guidelines;
    blocks.push({
      kind: 'Behavior guidelines',
      detail: `${reinforce} reinforce / ${avoid} avoid`,
      approxTokens,
    });
  }
  if (record.workflowSteering) {
    blocks.push({
      kind: 'Workflow steering',
      approxTokens: record.workflowSteering.approxTokens,
    });
  }
  if (record.conversationFeedback) {
    const { flaggedMessages, approxTokens } = record.conversationFeedback;
    blocks.push({
      kind: 'Conversation feedback',
      detail: `${flaggedMessages} flagged message${flaggedMessages === 1 ? '' : 's'}`,
      approxTokens,
    });
  }
  if (record.memoryBrief) {
    const { entries, approxTokens } = record.memoryBrief;
    blocks.push({
      kind: 'Private memory',
      detail: `${entries} reviewed ${entries === 1 ? 'memory' : 'memories'}, as background`,
      approxTokens,
    });
  }
  if (record.ambient) {
    blocks.push({
      kind: 'Ambient context',
      approxTokens: record.ambient.approxTokens,
    });
  }
  return blocks;
}

/**
 * Per-turn disclosure of Station-composed context. Token figures come from
 * the server's byte-derived estimate and therefore always carry `~`; this UI
 * never upgrades them into tokenizer measurements or a model-window claim.
 */
function StationInstructions({
  instructions,
}: {
  instructions: TurnProvenanceStationInstructions;
}) {
  if (instructions.channel === 'none') {
    return (
      <span>
        {instructions.reason === 'agent-disabled'
          ? 'Off for this Agent'
          : 'Station tool guidance is unavailable for the OpenCode connection.'}
      </span>
    );
  }
  const delivery =
    instructions.delivered === undefined
      ? 'Delivery unconfirmed'
      : instructions.delivered
        ? 'Delivery confirmed'
        : 'Withheld';
  return (
    <div>
      <div>
        {delivery} · {instructions.bytes} bytes · Version {instructions.version}
      </div>
      <div>
        {instructions.channel === 'first-turn'
          ? 'First message'
          : 'System prompt append'}
        {' · '}
        {instructions.sections.join(', ')}
      </div>
      <div>Digest {instructions.digest}</div>
      <details>
        <summary>View instruction text</summary>
        <pre className="context-injection__instructions">
          {instructions.text}
        </pre>
      </details>
    </div>
  );
}

export function ContextInjectionDisclosure({
  contextInjection,
}: ContextInjectionDisclosureProps) {
  const [open, setOpen] = useState(false);
  const navigate = useNavigationOptional()?.navigate;
  const detailsId = useId();
  const blocks = contextBlocks(contextInjection);

  // An OBSERVED record with no blocks is a fact the pipeline earned — Station
  // composed nothing for this turn — and it is not the same as the host's
  // `unavailable` slot, which means nothing was recorded either way. The host
  // only renders this component for `observed`, so reaching here with zero
  // blocks states the fact rather than discarding it.
  const instructions = contextInjection.stationInstructions;
  const count = blocks.length + Number(Boolean(instructions));
  if (count === 0) {
    return (
      <section
        className="context-injection context-injection--empty"
        aria-label="Added context for this turn"
      >
        <p className="context-injection__qualification">
          Station added no context this turn.
        </p>
      </section>
    );
  }

  return (
    <section
      className="context-injection"
      aria-label="Added context for this turn"
    >
      <button
        type="button"
        className="context-injection__summary"
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={() => setOpen((previous) => !previous)}
      >
        <span>
          Added context · {count} {count === 1 ? 'item' : 'items'}
        </span>
        {contextInjection.memoryBrief && (
          <span role="img" title="Private memory" aria-label="Private memory">
            <LockGlyph />
          </span>
        )}
        {contextInjection.knowledge && (
          <span role="img" title="Project sources" aria-label="Project sources">
            <FolderGlyph />
          </span>
        )}
        <span aria-hidden="true" className="context-injection__chevron">
          {open ? <ArrowDownGlyph /> : <ArrowRightGlyph />}
        </span>
      </button>

      {open && (
        <div id={detailsId} className="context-injection__detail">
          <dl className="context-injection__blocks">
            {instructions && (
              <div className="context-injection__block">
                <dt className="context-injection__kind">
                  Station instructions
                </dt>
                <dd className="context-injection__value">
                  <StationInstructions instructions={instructions} />
                </dd>
              </div>
            )}
            {blocks.map((block) => (
              <div className="context-injection__block" key={block.kind}>
                <dt className="context-injection__kind">{block.kind}</dt>
                <dd className="context-injection__value">
                  {block.detail && <span>{block.detail}</span>}
                  {block.approxTokens !== undefined && (
                    <span className="context-injection__size">
                      ~{block.approxTokens} tokens
                    </span>
                  )}
                </dd>
              </div>
            ))}
          </dl>
          {navigate && (
            <ActionRow
              label="Context controls"
              overflowLabel="More context controls"
              primaryFirst
              primary={
                contextInjection.memoryBrief && (
                  <Button
                    variant="ghost"
                    tone="link"
                    onClick={() => navigate('/settings', { view: 'knowledge' })}
                  >
                    Manage memories
                  </Button>
                )
              }
              secondary={
                contextInjection.knowledge && (
                  <Button
                    variant="ghost"
                    tone="link"
                    onClick={() => navigate('/customize/knowledge')}
                  >
                    Search sources
                  </Button>
                )
              }
            />
          )}
          {/* Two caveats, and the second matters more: without it a reader
              takes "N blocks" for everything Station sent the model. The
              record covers only what Station composed for this turn — the
              agent's own system prompt, its tool schemas and the prior
              conversation are assembled elsewhere and are not counted here. */}
          <p className="context-injection__qualification">
            Excludes the agent's system prompt, tools and chat history. Token
            counts are estimates.
          </p>
        </div>
      )}
    </section>
  );
}

export default ContextInjectionDisclosure;
