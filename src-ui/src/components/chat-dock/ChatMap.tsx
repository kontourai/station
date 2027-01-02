import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import {
  type ContextMenuPoint,
  useContextMenuGesture,
} from '../../hooks/useContextMenuGesture';
import { dismissOnEscape } from '../../hooks/useMenuFocus';
import { childWorkKindLabel } from '../../utils/child-work-display';
import { relativeTime } from '../../utils/relativeTime';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFactsById } from '../../views/home/work-facts';
import { Button } from '../Button';
import { ContextMenu, contextMenuAnchor } from '../ContextMenu';
import {
  AgentGlyph,
  ArrowDownGlyph,
  ArrowRightGlyph,
  CloseGlyph,
  FolderGlyph,
  MessageGlyph,
  MonitorGlyph,
} from '../icons/Glyph';
import {
  type ChatMapOptions,
  chatMapModel,
  type MapBranch,
  type MapPlaces,
} from './chatMapModel';
import type { MobileActivityGroup } from './mobile-activity-groups';
import './ChatMap.css';

interface Props {
  options: ChatMapOptions;
  now: number;
  groups: MobileActivityGroup[];
  workFacts?: WorkFactsById;
  projectNames?: ReadonlyMap<string, string>;
  renderItem: (
    group: MobileActivityGroup,
    item: HomeWorkItem,
    node: { content: ReactNode; inspect?: () => void },
  ) => ReactNode;
  onActivate: (item: HomeWorkItem) => void;
}

function AgentName({ row }: { row: MapBranch }) {
  const name = row.child && childWorkKindLabel(row.child, row.title);
  return name ? <span className="chat-map__name">{name}</span> : null;
}

function NodeText({ row }: { row: MapBranch }) {
  return (
    <span className="chat-map__content">
      <span className="chat-map__title">
        {row.kind === 'Sub-agent' ? <AgentGlyph /> : <MessageGlyph />}
        <strong title={row.title}>{row.title}</strong>
      </span>
      <AgentName row={row} />
      <span className="chat-map__facts">
        <span>{row.kind}</span>
        <span className="chat-map__state">
          {row.offline ? 'Offline' : row.word}
        </span>
      </span>
      <span className="chat-map__station">
        <MonitorGlyph />
        <span>{row.station}</span>
      </span>
    </span>
  );
}

function canReadAgent(row: MapBranch) {
  return (
    !row.item.environmentId &&
    (row.child?.transcript || row.child?.controls?.steer)
  );
}

function SubagentNode({
  row,
  inspect,
  open,
  parent,
}: {
  row: MapBranch;
  inspect?: () => void;
  open: () => void;
  parent: () => void;
}) {
  const [menu, setMenu] = useState<{
    origin: HTMLElement;
    at: ContextMenuPoint;
  }>();
  const gesture = useContextMenuGesture({
    onOpen: (origin, point) => {
      setMenu({ origin, at: contextMenuAnchor(origin, point) });
      return true;
    },
  });
  return (
    <>
      <button
        type="button"
        className="chat-map__agent chat-dock-inbox__item"
        {...gesture}
        onClick={inspect ?? open}
      >
        <NodeText row={row} />
      </button>
      {menu && (
        <ContextMenu
          {...menu}
          label={`Actions for ${row.title}`}
          onClose={() => setMenu(undefined)}
          actions={[
            ...(canReadAgent(row)
              ? [{ key: 'child', label: 'Open transcript', onSelect: open }]
              : []),
            { key: 'parent', label: 'Open parent', onSelect: parent },
          ]}
        />
      )}
    </>
  );
}

function ProjectSection({
  label,
  initial,
  running,
  waiting,
  count,
  children,
}: {
  label: string;
  initial: boolean;
  running: number;
  waiting: number;
  count: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(initial);
  return (
    <section className="chat-map__project" aria-label={label}>
      <h3>
        <button
          type="button"
          className="chat-map__heading"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? <ArrowDownGlyph /> : <ArrowRightGlyph />}
          <FolderGlyph />
          <strong>{label}</strong>
          <span>
            {[
              waiting ? `${waiting} need${waiting === 1 ? 's' : ''} you` : '',
              running ? `${running} running` : '',
              !waiting && !running ? `${count} total` : '',
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </button>
      </h3>
      {open && <div className="chat-map__plot">{children}</div>}
    </section>
  );
}

/** A branch's initial page stays put when its work changes status. */
function Branches({
  rows,
  render,
  depth = 0,
  large,
}: {
  rows: MapBranch[];
  render: (row: MapBranch) => ReactNode;
  depth?: number;
  large: boolean;
}) {
  const [limit, setLimit] = useState(() =>
    large
      ? Math.max(
          depth ? 3 : 6,
          rows.filter((row) => row.containsWaiting).length,
        )
      : Infinity,
  );
  return (
    <ul className="chat-map__branches">
      {rows.slice(0, limit).map((row) => (
        <li key={row.key}>
          {render(row)}
          {row.children.length > 0 && (
            <Branches
              rows={row.children}
              depth={depth + 1}
              render={render}
              large={large}
            />
          )}
        </li>
      ))}
      {rows.length > limit && (
        <li>
          <Button variant="secondary" onClick={() => setLimit(limit + 12)}>
            Show {Math.min(12, rows.length - limit)} more
          </Button>
        </li>
      )}
    </ul>
  );
}

export default function ChatMap({
  options,
  groups,
  now,
  workFacts,
  projectNames,
  renderItem,
  onActivate,
}: Props) {
  const previous = useRef<MapPlaces | undefined>(undefined);
  const { sections, lookup, offline, places } = chatMapModel(
    groups,
    options,
    now,
    workFacts,
    projectNames,
    previous.current,
  );
  useLayoutEffect(() => {
    previous.current = places;
  }, [places]);
  const [selected, setSelected] = useState<string>();
  const origin = useRef<HTMLElement | null>(null);
  const detail = useRef<HTMLElement | null>(null);
  const current = selected && lookup.get(selected);
  const open = (row: MapBranch) => {
    if (row.child && canReadAgent(row)) {
      options.openAgent(
        row.child.reporterThreadId,
        row.child.childId,
        row.title,
      );
      options.reveal();
    } else onActivate(row.item);
  };
  useLayoutEffect(() => {
    if (selected) detail.current?.focus({ preventScroll: true });
  }, [selected]);
  const close = () => {
    setSelected(undefined);
    origin.current?.focus({ preventScroll: true });
  };
  const inspect = (row: MapBranch) => {
    origin.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setSelected(row.key);
  };
  const render = (row: MapBranch) => {
    const choose =
      !options.phone || (row.child && !canReadAgent(row))
        ? () => inspect(row)
        : undefined;
    return (
      <div
        className="chat-map__node"
        data-state={
          row.offline
            ? 'offline'
            : row.waiting
              ? 'waiting'
              : row.running
                ? 'running'
                : undefined
        }
        data-selected={selected === row.key || undefined}
      >
        {row.offline ? (
          <NodeText row={row} />
        ) : row.child ? (
          <SubagentNode
            row={row}
            inspect={choose}
            open={() => open(row)}
            parent={() => onActivate(row.item)}
          />
        ) : (
          renderItem(row.group, row.item, {
            content: <NodeText row={row} />,
            inspect: choose,
          })
        )}
      </div>
    );
  };
  const large = lookup.size > 24;
  if (!sections.length && !offline.length) return null;
  return (
    <div className="chat-map" data-phone={options.phone || undefined}>
      <div className="chat-map__projects">
        {sections.map((project, i) => (
          <ProjectSection
            key={project.key}
            label={project.label}
            waiting={project.waiting}
            running={project.running}
            count={project.count}
            initial={
              !!project.waiting ||
              i === 0 ||
              (!options.phone && (!large || i < 3))
            }
          >
            <Branches rows={project.roots} render={render} large={large} />
          </ProjectSection>
        ))}
        {offline.map((station) => (
          <section key={station.id} className="chat-map__offline">
            <h3>
              <MonitorGlyph /> {station.name}
            </h3>
            <span>
              Offline
              {station.lastSeen
                ? ` · last seen ${relativeTime(station.lastSeen, now, 'explicit')}`
                : ''}
            </span>
            {station.rows.length > 0 && (
              <ul>
                {station.rows.map((row) => (
                  <li key={row.id}>{row.title}</li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
      {current && !current.offline && (
        <aside
          ref={detail}
          className="chat-map__detail"
          aria-label={current.title}
          tabIndex={-1}
          onKeyDown={(event) => dismissOnEscape(event, close)}
        >
          <Button variant="ghost" aria-label="Close details" onClick={close}>
            <CloseGlyph />
          </Button>
          <span>{current.kind}</span>
          <h3>{current.title}</h3>
          <AgentName row={current} />
          <p>
            {current.word} · {current.station}
          </p>
          {current.child ? (
            current.child.model && <p>{current.child.model.id}</p>
          ) : (
            <p>
              {current.item.agentLabel} · {current.item.modelLabel}
            </p>
          )}
          {workFacts?.get(current.item.id)?.observedWorkspace?.branch && (
            <p>{workFacts.get(current.item.id)?.observedWorkspace?.branch}</p>
          )}
          {current.child && (
            <p>{current.child.result?.summary ?? current.child.progress}</p>
          )}
          <Button variant="primary" onClick={() => open(current)}>
            {current.child
              ? !canReadAgent(current)
                ? 'Open parent'
                : 'Open transcript'
              : current.item.kind === 'task'
                ? 'Open task'
                : 'Open chat'}
          </Button>
        </aside>
      )}
    </div>
  );
}
