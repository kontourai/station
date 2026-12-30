import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import type { DevicePresentation } from '@kontourai/station-contracts/system-status';
import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { useState } from 'react';
import type { AgentData } from '../../contexts/AgentsContext';
import { useBackgroundStatusReconciliation } from '../../hooks/useBackgroundStatusReconciliation';
import { openExternalLink } from '../../platform/openExternalLink';
import { ActionRow } from '../ActionRow';
import { type AgentFixRoute, AgentReadinessCell } from '../AgentReadinessCell';
import { agentRunnability } from '../agent-runnability';
import { Button } from '../Button';
import { InlineCodeText } from '../connections/InlineCodeText';
import { EngineGlyph, PlusGlyph, RefreshGlyph } from '../icons/Glyph';
import { inItsPlace, latePart } from '../LazyBoundary';
import { SkeletonBlock } from '../state';
import './ChatStart.css';

const EnginePicker = latePart(
  () =>
    import('../EnginePicker').then((module) => ({
      default: module.EnginePicker,
    })),
  inItsPlace(
    'engine choices',
    <SkeletonBlock count={1} label="Opening engine choices" />,
  ),
);

/** Setup guidance reads server prerequisites; installation and sign-in remain explicit actions. */
export function ChatSetupHelper({
  agents,
  connections,
  devicePresentation,
  environmentId,
  busy,
  onRepair,
  onSetup,
  onModels,
  onCheck,
}: {
  agents: AgentData[];
  connections: AgentConnectionView[];
  devicePresentation?: DevicePresentation;
  environmentId?: string | null;
  busy: boolean;
  onRepair: (agent: AgentData, route: AgentFixRoute) => void;
  onSetup: (agent?: AgentData) => void;
  onModels: () => void;
  onCheck: () => void;
}) {
  const [choosingStationEngine, setChoosingStationEngine] = useState(false);
  useBackgroundStatusReconciliation({
    active: !busy,
    initialDelayMs: null,
    recheckOnFocus: true,
    recheckOnVisible: true,
    recheckOnOnline: false,
    eventDebounceMs: 1_500,
    check: () => {
      onCheck();
    },
  });
  return (
    <section className="chat-start__setup" aria-label="Set up an engine">
      <div className="chat-start__recent-heading">
        <h4>Connect an engine or model to start chatting</h4>
        <Button variant="ghost" tone="link" pending={busy} onClick={onCheck}>
          <RefreshGlyph /> Check again
        </Button>
      </div>
      <ul className="chat-start__setup-agents">
        {agents.map((agent) => {
          const connection = connections.find(
            (entry) => entry.id === agent.execution?.agentConnectionId,
          );
          const prerequisites =
            connection?.prerequisites.filter(
              (item) => item.status !== 'installed',
            ) ?? [];
          const runnability = agentRunnability(agent);
          const ambiguous =
            agent.unavailableFix?.code === MODEL_PROVIDER_AMBIGUOUS_CODE;
          const reason =
            runnability.runnable || ambiguous ? undefined : runnability.reason;
          const canSignIn =
            connection?.type === 'claude' || connection?.type === 'codex';
          return (
            <li className="chat-start__setup-agent" key={agent.slug}>
              <span className="chat-start__setup-agent-row">
                <strong>{agent.name}</strong>
                <AgentReadinessCell
                  agent={agent}
                  agentName={agent.name}
                  devicePresentation={devicePresentation}
                  environmentId={environmentId}
                  fixDisabled={busy}
                  compact
                  part={
                    agent.slug === 'station' && !ambiguous ? 'status' : 'both'
                  }
                  onFix={(route) => onRepair(agent, route)}
                />
                {agent.slug === 'station' && !ambiguous && (
                  <Button
                    variant="ghost"
                    tone="link"
                    disabled={busy}
                    onClick={() => setChoosingStationEngine(true)}
                  >
                    Choose AI for Station
                  </Button>
                )}
              </span>
              {(reason || prerequisites.length > 0 || canSignIn) && (
                <details className="chat-start__setup-details">
                  <summary>Details</summary>
                  {reason && <p>{reason}</p>}
                  {prerequisites.map((item) => (
                    <div key={item.id}>
                      <p>
                        <strong>{item.name}</strong> {item.description}
                      </p>
                      {item.installGuide && (
                        <>
                          <ol>
                            {item.installGuide.steps.map((step) => (
                              <li key={step}>
                                <InlineCodeText text={step} />
                              </li>
                            ))}
                          </ol>
                          {item.installGuide.commands?.map((command) => (
                            <pre key={command}>
                              <code>{command}</code>
                            </pre>
                          ))}
                          {item.installGuide.links?.map((link) => (
                            <Button
                              key={link}
                              variant="ghost"
                              tone="link"
                              onClick={() => void openExternalLink(link)}
                            >
                              Open installation guide
                            </Button>
                          ))}
                        </>
                      )}
                    </div>
                  ))}
                  {canSignIn && (
                    <Button
                      variant="ghost"
                      tone="link"
                      onClick={() => onSetup(agent)}
                    >
                      Sign in or manage accounts
                    </Button>
                  )}
                </details>
              )}
            </li>
          );
        })}
      </ul>
      {choosingStationEngine && (
        <EnginePicker
          title="Choose what powers the Station agent"
          description="Choose an engine or provider for the Station agent."
          onDismiss={() => setChoosingStationEngine(false)}
          onChosen={() => {
            setChoosingStationEngine(false);
            onCheck();
          }}
        />
      )}
      <ActionRow
        className="chat-start__setup-actions"
        primary={
          <Button variant="primary" onClick={() => onSetup()}>
            <EngineGlyph /> Set up an engine
          </Button>
        }
        secondary={
          <Button variant="secondary" onClick={onModels}>
            <PlusGlyph /> Add a provider
          </Button>
        }
        overflowLabel="More setup actions"
      />
    </section>
  );
}
