import { useMemo } from 'react';
import {
  type AgentData,
  useAgentCatalogRead,
  useAgents,
} from '../../contexts/AgentsContext';
import { agentRunsOn } from '../../lib/agentRunsOn';
import { waitLabel } from '../../utils/readiness-wait';
import { agentRunnability } from '../agent-runnability';
import { AgentIcon } from '../icons/AgentIcon';
import { SearchableChoice } from '../SearchableChoice';
import { SkeletonList } from '../state';
import {
  schedulerAgentOptions,
  schedulerAgentRunnability,
} from './schedulerAgentOptions';
import '../../views/ScheduleView.css';

const toolCount = ({ toolsConfig }: AgentData) =>
  (toolsConfig?.available?.length ?? 0) +
  (toolsConfig?.mcpServers?.length ?? 0);

export function AgentPicker({
  value,
  onChange,
  catalogErrorId,
  anyEngine = false,
  id,
  label,
  allowUnavailable = false,
}: {
  value: string;
  /** The form field that names this choice; its label points at `id`. */
  id?: string;
  label?: string;
  /** The choice records who did the work, so the Agent need not run now. */
  allowUnavailable?: boolean;
  /** Offer every engine: the automation runs in a chat, not on Station's engine. */
  anyEngine?: boolean;
  onChange: (slug: string) => void;
  /**
   * #1536 S1: the id of the host's catalog-failure message, when the host is
   * showing one. Passed in rather than hardcoded — the previous version named
   * an element that exists only beside the non-monitor Agent field, so a
   * monitor job's trigger described itself by an id that was not on the page.
   * A dangling `aria-describedby` announces nothing, which is worse than
   * silence because it reads as covered.
   */
  catalogErrorId?: string;
}) {
  const agents = useAgents();
  const { loaded: agentsLoaded, settled: agentsSettled } =
    useAgentCatalogRead();
  const { eligible } = useMemo(
    () => schedulerAgentOptions(agents, { anyEngine }),
    [agents, anyEngine],
  );
  const selected = agents.find((a) => a.slug === value);
  const selectedRunnability = schedulerAgentRunnability(agents, value, {
    anyEngine,
  });

  // #1536 H1-2: an unanswered catalog is `[]`, which is indistinguishable from
  // one that genuinely holds nothing. "No runnable agents" is a verdict, so it
  // waits for the answer.
  //
  // #1536 D2: and it waits on SETTLED, not on loaded. Gating the skeleton on
  // `isSuccess` meant a FAILED read kept it spinning forever — beside the
  // field's own "could not load the Agent catalog / Retry", which is the
  // sentence that actually explains it. Three states, three renderings.
  if (!agentsSettled && !eligible.length) {
    // Still arriving. The control itself is what is waiting, so the shared
    // placeholder stands in for it — labelled rather than spelled out in a
    // bespoke sentence (SHELL-13; enforced by `check-prepush-static-gates`).
    return <SkeletonList count={1} compact label="Loading agents" />;
  }

  if (!agentsLoaded && !eligible.length) {
    // The read ANSWERED, with a failure. The trigger says nothing about agents
    // — there is nothing to say — and the field's error carries the reason and
    // the retry. A verdict here would be a second, weaker account of the same
    // failure.
    return (
      <button
        type="button"
        // `choice-trigger` is #1546's shared picker vocabulary. This render
        // path is newer than that change, so the merge could not carry the
        // class onto it — every trigger in this picker wears it.
        id={id}
        className={`choice-trigger searchable-choice__trigger${label ? ' choice-trigger--field' : ''}`}
        disabled
        // #1536 R5: "Agent unavailable" overclaimed — no Agent has been found
        // unavailable; the CATALOG did not load, which is a different fact and
        // the one the host's message explains. Pointing at that message rather
        // than restating it keeps one account of the failure.
        aria-label={label ? `${label}, ${value}` : 'Agent catalog unavailable'}
        {...(catalogErrorId ? { 'aria-describedby': catalogErrorId } : {})}
      >
        {label && <span className="agent-picker__trigger-name">{value}</span>}
      </button>
    );
  }

  // Nothing the runner could resolve even in principle. The trigger stays
  // disabled because there is no list to open, and the form beside it — not a
  // dead row here — carries the reason (`SCHEDULER_ENGINE_AGENT_NOTE`).
  if (!eligible.length) {
    return (
      <button
        type="button"
        className="choice-trigger searchable-choice__trigger"
        disabled
      >
        {selected ? (
          <>
            <AgentIcon agent={selected} size="small" />
            <span className="agent-picker__trigger-name">{selected.name}</span>
            <span className="agent-picker__trigger-model">
              Not runnable here
            </span>
          </>
        ) : (
          'No runnable agents'
        )}
      </button>
    );
  }

  return (
    <SearchableChoice
      id={id}
      label={label}
      listLabel={label ?? 'Choose scheduled Agent'}
      listTitle={label ?? 'Agent'}
      noun="agents"
      value={value}
      placeholder={selected?.name ?? (value || 'Select agent…')}
      onChange={onChange}
      trigger={
        <>
          {selected && <AgentIcon agent={selected} size="small" />}
          <span className="agent-picker__trigger-name">
            {selected ? selected.name : value || 'Select agent…'}
          </span>{' '}
          {selected && (
            <span className="agent-picker__trigger-model">
              {allowUnavailable || selectedRunnability.runnable
                ? agentRunsOn(selected).text
                : 'Not runnable here'}
            </span>
          )}
        </>
      }
      options={eligible.map((agent) => {
        const runnability = agentRunnability(agent);
        const usable = allowUnavailable || runnability.runnable;
        const tools = toolCount(agent);
        return {
          id: agent.slug,
          label: agent.name,
          note: agent.slug,
          icon: <AgentIcon agent={agent} size={28} />,
          disabled: !usable,
          detail: usable ? (
            [
              agentRunsOn(agent).text,
              tools > 0 && `${tools} tools`,
              waitLabel(agent),
            ]
              .filter(Boolean)
              .join(' · ')
          ) : (
            <span className="agent-picker__option-reason">
              Not runnable here — {runnability.reason}
            </span>
          ),
        };
      })}
    />
  );
}
