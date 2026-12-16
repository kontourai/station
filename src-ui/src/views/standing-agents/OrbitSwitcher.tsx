import type { StandingAgentRecord } from '@kontourai/station-contracts/standing-agents';
import { useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { ArrowDownGlyph } from '../../components/icons/Glyph';
import { FilteredEmpty } from '../../components/state';
import type { AgentSummary } from '../../types';
import { PinMark } from '../customize/pin-mark';
import { orbitPinId, useCustomizePins } from '../customize/useCustomizePins';
import { OrbitPatch, patchVariant } from './OrbitPatch';

export function OrbitSwitcher({
  agent,
  agents,
  templates,
  disabled,
  select,
  create,
}: {
  agent: StandingAgentRecord;
  agents: StandingAgentRecord[];
  templates: AgentSummary[];
  disabled: boolean;
  select: (agent: StandingAgentRecord) => void;
  create: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [explain, setExplain] = useState(false);
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const pins = useCustomizePins();
  const id = orbitPinId(agent.id);
  const pinned = pins.isPinned(id);
  const reason = pins.pinBlockedReason(id);
  const close = () => {
    setOpen(false);
    setQuery('');
  };
  const count = agents.length === 1 ? '1 agent' : `${agents.length} agents`;
  const templateNames = new Map<string, string>(
    templates.map((item) => [item.slug, item.name]),
  );
  const template = (row: StandingAgentRecord) =>
    templateNames.get(row.agentSlug) ?? row.agentSlug;
  const term = query.trim().toLocaleLowerCase();
  const matches = open
    ? agents
        .filter((row) =>
          [row.name, template(row), row.instructions].some((text) =>
            text?.toLocaleLowerCase().includes(term),
          ),
        )
        .sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { numeric: true }),
        )
    : [];
  return (
    <div className="orbit-switcher">
      <Button
        className="choice-trigger orbit-switch"
        variant="ghost"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Switch Orbit agent, ${agent.name}, ${count}`}
        onClick={() => setOpen(true)}
      >
        <OrbitPatch compact name={agent.name} variant={patchVariant(agent)} />
        <span>
          <strong>{agent.name}</strong>
          <small>{count} in Orbit</small>
        </span>
        <ArrowDownGlyph className="choice-caret" />
      </Button>
      <Button
        variant="ghost"
        className="orbit-pin"
        aria-pressed={pinned}
        aria-label={`Pin ${agent.name} to sidebar`}
        title={reason ?? (pinned ? 'Unpin from sidebar' : 'Pin to sidebar')}
        aria-disabled={!!reason}
        aria-description={reason ?? undefined}
        onClick={() => {
          if (reason) {
            setExplain(!explain);
            return;
          }
          if (pinned) pins.unpin(id);
          else pins.pin(id);
        }}
      >
        <PinMark />
        <span>{pinned ? 'Pinned' : 'Pin to sidebar'}</span>
      </Button>
      {reason && explain && <p role="status">{reason}</p>}
      {open && (
        <Dialog
          open
          title="Orbit agents"
          onClose={close}
          closeLabel="Close agent list"
          initialFocusRef={search}
          initialFocusPolicy="desktop"
          footer={
            <Button
              variant="primary"
              onClick={() => {
                close();
                create();
              }}
            >
              Create Orbit agent
            </Button>
          }
        >
          <div className="orbit-directory content-stack">
            <input
              ref={search}
              type="search"
              className="page__search-input"
              aria-label="Search Orbit agents"
              placeholder="Search by name, task or template"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key !== 'Enter' ||
                  event.nativeEvent.isComposing ||
                  matches.length !== 1
                )
                  return;
                event.preventDefault();
                close();
                select(matches[0]);
              }}
            />
            {!matches.length ? (
              <FilteredEmpty
                query={query}
                noun="Orbit agents"
                onClear={() => {
                  setQuery('');
                  search.current?.focus();
                }}
              />
            ) : (
              <nav aria-label="Orbit agents" className="standing-agent-list">
                {matches.map((row) => (
                  <Button
                    variant="ghost"
                    key={row.id}
                    aria-current={row.id === agent.id ? 'page' : undefined}
                    onClick={() => {
                      close();
                      select(row);
                    }}
                  >
                    <OrbitPatch
                      compact
                      name={row.name}
                      variant={patchVariant(row)}
                    />
                    <span>
                      <strong>{row.name}</strong>
                      <small>
                        {template(row)}
                        {!row.home.started
                          ? ' · Chat not started'
                          : row.host.kind === 'peer'
                            ? ' · Saved Station'
                            : ''}
                      </small>
                    </span>
                    {pins.isPinned(orbitPinId(row.id)) && <PinMark />}
                  </Button>
                ))}
              </nav>
            )}
          </div>
        </Dialog>
      )}
    </div>
  );
}
