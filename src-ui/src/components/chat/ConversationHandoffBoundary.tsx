import {
  type ConversationContextBoundaryPolicy,
  isSummaryContextBoundary,
} from '@kontourai/station-contracts/conversation-context-boundary';
import {
  CONVERSATION_HANDOFF_DISCLOSURE_LABELS,
  type ConversationHandoffProjection,
  type ConversationHandoffResetField,
} from '@kontourai/station-contracts/orchestration';
import type { TurnProvenanceEngine } from '@kontourai/station-contracts/turn-provenance';
import type { AgentData } from '../../contexts/AgentsContext';
import { agentEngineDescriptor } from '../../utils/engine';
import { modelIdentityLabel } from '../../utils/modelCapabilities';
import { engineChipLabel } from '../badges/EngineChip';
import { BrandIcon } from '../icons/BrandIcon';
import { normalizedDisplayLabel } from './message-bubble/MessageAttribution';
import {
  MarkerDisclosure,
  TranscriptChangeMarker,
} from './TranscriptChangeMarker';
import './ConversationHandoff.css';

/**
 * Size of the recent-messages slice a handoff seeds the new engine with: the
 * server's default transcript seed budget (`TRANSCRIPT_SEED_DEFAULT_TOKEN_BUDGET`,
 * 8,000 tokens) — an upper bound, since a short chat carries less.
 */
const HANDOFF_SEED_BUDGET_LABEL = '8K';

/** What starts fresh, in the order and words of chat-24. */
const RESET_WORDS: ReadonlyArray<[ConversationHandoffResetField, string]> = [
  ['sessionApprovals', 'Approvals'],
  ['mcpAndEngineConfiguration', 'tool servers'],
  ['queuedRequests', 'queued messages'],
];

function listWords(words: readonly string[]): string {
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

function startsFreshSentence(handoff: ConversationHandoffProjection): string {
  const words = RESET_WORDS.filter(([field]) =>
    handoff.reset.includes(field),
  ).map(([, word], index) => (index === 0 ? word : word.toLowerCase()));
  if (words.length === 0) return '';
  const subject = listWords(words);
  return `${subject.charAt(0).toUpperCase()}${subject.slice(1)} start fresh.`;
}

/**
 * What the new engine was given, in one sentence. The record's `carried`
 * list is the same for every switch, so the start comes from what the
 * server actually seeds (`conversation-lineage.ts` `handoffTranscriptContext`):
 * nothing after an empty fresh context, the retained summary after a summary
 * one, the engine's own earlier conversation on a return, else recent
 * messages under the default budget.
 */
type SwitchStart = 'native' | 'none' | 'summary' | 'recent' | 'unstated';

function switchStart(
  handoff: ConversationHandoffProjection,
  startedFrom: ConversationContextBoundaryPolicy | undefined,
): SwitchStart {
  if (handoff.nativeReturn || handoff.carried.includes('nativeSession'))
    return 'native';
  if (startedFrom === 'empty-next-cold-start') return 'none';
  if (startedFrom && isSummaryContextBoundary(startedFrom)) return 'summary';
  return handoff.carried.includes('authorizedTranscript')
    ? 'recent'
    : 'unstated';
}

function readSentence(start: SwitchStart, agentName: string): string {
  switch (start) {
    case 'native':
      return `${agentName} picked up its earlier conversation and read what it missed.`;
    case 'none':
      return `${agentName} read no earlier messages.`;
    case 'summary':
      return `${agentName} read a summary instead of recent messages.`;
    case 'recent':
      return `${agentName} read up to about ${HANDOFF_SEED_BUDGET_LABEL} tokens of recent messages.`;
    case 'unstated':
      return '';
  }
}

/**
 * chat-24 "engine switch": the chat moved to another Agent or engine. The
 * pill names where it went as "agent · engine" (glossary); the line says what
 * the new engine was given and what starts fresh. The full carried and reset
 * lists stay behind "What carried and reset". Drawn only for a switch that
 * ran (`transcriptChangeFacts`).
 */
export function ConversationHandoffBoundary({
  handoff,
  agents,
  previousEngine,
  startedFrom,
}: {
  handoff: ConversationHandoffProjection;
  agents: AgentData[];
  previousEngine?: TurnProvenanceEngine;
  startedFrom?: ConversationContextBoundaryPolicy;
}) {
  const agent = agents.find(
    (candidate) => candidate.slug === handoff.targetAgentId,
  );
  const agentName = agent?.name ?? `deleted Agent “${handoff.targetAgentId}”`;
  const currentConnectionId = agent?.execution?.agentConnectionId;
  const currentDescriptor = agent ? agentEngineDescriptor(agent) : null;
  const engineName = !handoff.targetConnectionId
    ? 'Station'
    : currentConnectionId === handoff.targetConnectionId && currentDescriptor
      ? engineChipLabel(currentDescriptor)
      : 'engine unavailable';
  const repeatsAgent =
    normalizedDisplayLabel(agentName) === normalizedDisplayLabel(engineName);
  const target = repeatsAgent ? agentName : `${agentName} · ${engineName}`;
  const model = handoff.targetModelId
    ? ` · ${modelIdentityLabel(handoff.targetModelId)}`
    : '';
  const switched = `Switched to ${target}${model}`;
  const start = switchStart(handoff, startedFrom);
  // The record lists recent messages as carried for every switch; a start
  // that seeded none (an empty or summary fresh context) did not carry them.
  const carried =
    start === 'none' || start === 'summary'
      ? handoff.carried.filter((field) => field !== 'authorizedTranscript')
      : handoff.carried;
  const note = [readSentence(start, agentName), startsFreshSentence(handoff)]
    .filter(Boolean)
    .join(' ');

  return (
    <TranscriptChangeMarker
      kind="engine"
      pill={
        <>
          {previousEngine || handoff.targetProvider ? (
            <span className="transcript-change__tiles" aria-hidden="true">
              {previousEngine ? (
                <BrandIcon
                  name={previousEngine.displayName ?? previousEngine.provider}
                  engineId={previousEngine.provider}
                  size={16}
                />
              ) : null}
              {previousEngine && handoff.targetProvider ? '→' : null}
              {handoff.targetProvider ? (
                <BrandIcon
                  name={engineName}
                  engineId={handoff.targetProvider}
                  size={16}
                />
              ) : null}
            </span>
          ) : null}
          {switched}
        </>
      }
      note={note}
    >
      {handoff.targetConnectionId && engineName === 'engine unavailable' && (
        <small>{`Recorded engine connection: ${handoff.targetConnectionId}`}</small>
      )}
      <MarkerDisclosure summary="What carried and reset">
        <div className="conversation-handoff-boundary__disclosure">
          <div>
            <span>Carried</span>
            <ul>
              {carried.map((field) => (
                <li key={field}>
                  {CONVERSATION_HANDOFF_DISCLOSURE_LABELS[field]}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <span>Reset</span>
            <ul>
              {handoff.reset.map((field) => (
                <li key={field}>
                  {CONVERSATION_HANDOFF_DISCLOSURE_LABELS[field]}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </MarkerDisclosure>
    </TranscriptChangeMarker>
  );
}
