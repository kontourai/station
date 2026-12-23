import { type StandingAgentRecord } from '@kontourai/station-contracts/standing-agents';
import {
  type MouseEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from 'react';
import { customizeItemForView } from '../../app-shell/destination-registry';
import { resolveViewFromPath } from '../../app-shell/routing';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { wantsNativeContextMenu } from '../../lib/native-context-menu';
import { PinMark } from '../../views/customize/pin-mark';
import {
  type CustomizeItem,
  useCustomizeGroups,
} from '../../views/customize/useCustomizeGroups';
import { useCustomizePins } from '../../views/customize/useCustomizePins';
import type { SidebarPin } from '../../views/customize/useSidebarPins';
import {
  OrbitPatch,
  patchVariant,
} from '../../views/standing-agents/OrbitPatch';
import { useStandingAgents } from '../../views/standing-agents/useStandingAgents';
import {
  type AnchoredMenuAction,
  AnchoredMenuActions,
} from '../AnchoredMenuActions';
import { ArrowDownGlyph, ArrowUpGlyph } from '../icons/Glyph';
import { announcePin } from './pinAnnouncer';
import { QuietRow } from './QuietRow';
import './ProjectSidebarBoards.css';
import './PinnedRows.css';

interface PinnedRowsProps {
  orbitOnly?: boolean;
  orbitScope?: ReturnType<typeof useHostRequestAuthorityScope>;
  collapsed: boolean;
  isMobile: boolean;
  navigate: (path: string) => void;
  activePath: string;
  onAfterNavigate?: () => void;
}

/** The last button above `container`, for focus when no pinned row is left. */
function buttonBefore(container: HTMLElement): HTMLElement | null {
  const body = container.closest('.sidebar__body');
  let found: HTMLElement | null = null;
  for (const button of body?.querySelectorAll<HTMLElement>('button') ?? []) {
    if (
      button.compareDocumentPosition(container) &
      Node.DOCUMENT_POSITION_FOLLOWING
    )
      found = button;
  }
  return found;
}

/**
 * One pinned row: the item's own link with its own attention dot, and its
 * menu. The menu is the shared floating `AnchoredMenuActions`, so it covers the rows
 * below it instead of pushing them: Move up and Move down act on those rows,
 * and they must stay where they are while the menu is open. The rail draws
 * neither the `⋯` nor the menu.
 */
function PinnedRow({
  entry,
  item,
  agent,
  current,
  collapsed,
  isMobile,
  open,
  rowRef,
  menuItems,
  menuNote,
  onSelect,
  onOpenRequest,
  onContextMenu,
}: {
  entry: SidebarPin;
  item: CustomizeItem | undefined;
  agent?: StandingAgentRecord;
  current: boolean;
  collapsed: boolean;
  isMobile: boolean;
  open: boolean;
  rowRef: RefObject<HTMLDivElement | null>;
  menuItems: readonly AnchoredMenuAction[];
  /** Why the menu's items cannot run, when pins cannot be changed. */
  menuNote?: string;
  onSelect: () => void;
  onOpenRequest: (open: boolean) => void;
  onContextMenu: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const needsAttention = item?.needsAttention ?? false;
  return (
    <div className="sidebar__board-row" data-pinned-id={entry.id} ref={rowRef}>
      <div className="sidebar__board-row-main">
        <QuietRow
          label={entry.label}
          // The dot's meaning joins the name: a dot alone says nothing to
          // assistive technology.
          accessibleLabel={
            needsAttention ? `${entry.label}, needs attention` : entry.label
          }
          icon={
            agent ? (
              <OrbitPatch
                name={agent.name}
                compact
                variant={patchVariant(agent)}
              />
            ) : (
              (item?.icon ?? <PinMark />)
            )
          }
          current={current}
          collapsed={collapsed}
          trailing={
            needsAttention ? (
              <span className="sidebar__pinned-dot" aria-hidden="true" />
            ) : null
          }
          onSelect={onSelect}
          onContextMenu={onContextMenu}
        />
        {!collapsed && (
          <AnchoredMenuActions
            items={menuItems}
            note={menuNote}
            label={`${entry.label} actions`}
            triggerClassName="sidebar__board-menu-trigger"
            triggerContent={<span aria-hidden="true">⋯</span>}
            open={open}
            onOpenRequest={onOpenRequest}
            // On a desktop sidebar the menu opens beside the row, as drawn; in
            // the phone drawer it opens under the `⋯`, inside the drawer.
            placeBeside={isMobile ? undefined : () => rowRef.current}
          />
        )}
      </div>
    </div>
  );
}

/**
 * One group of sidebar pins (`navigation-09`). Each row is its item's own link with its own attention dot.
 * A row's `⋯` (or a right-click, or the keyboard's context-menu gesture) offers
 * Unpin from sidebar, Move up and Move down, so a pin is placed, moved and
 * removed without a mouse.
 */
export default function PinnedRows(props: PinnedRowsProps) {
  if (props.orbitScope)
    return <WithOrbit {...props} scope={props.orbitScope} />;
  return props.orbitOnly ? <Rows {...props} /> : <CustomizeRows {...props} />;
}

function CustomizeRows(props: PinnedRowsProps) {
  const items = new Map(
    useCustomizeGroups().flatMap((group) =>
      group.items.map((item) => [item.id, item] as const),
    ),
  );
  return <Rows {...props} items={items} />;
}

function WithOrbit({
  scope,
  ...props
}: PinnedRowsProps & {
  scope: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
}) {
  const inventory = useStandingAgents(scope);
  return (
    <Rows
      {...props}
      agents={inventory.data?.agents}
      loading={inventory.isPending}
    />
  );
}

function Rows({
  orbitOnly = false,
  items,
  agents,
  loading,
  collapsed,
  isMobile,
  navigate,
  activePath,
  onAfterNavigate,
}: PinnedRowsProps & {
  items?: Map<string, CustomizeItem>;
  agents?: StandingAgentRecord[];
  loading?: boolean;
}) {
  const {
    pinned: entries,
    unpin,
    move,
    unavailableReason,
  } = useCustomizePins();
  const byId = new Map(agents?.map((agent) => [agent.id, agent]));
  const pinned = entries
    .filter((entry) => Boolean(entry.orbitId) === orbitOnly)
    .map((entry) =>
      entry.orbitId
        ? {
            ...entry,
            label:
              byId.get(entry.orbitId)?.name ??
              (loading ? 'Loading Orbit agent…' : entry.label),
          }
        : entry,
    );
  const currentItem = customizeItemForView(resolveViewFromPath(activePath));
  const [openId, setOpenId] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, RefObject<HTMLDivElement | null>>());
  const rowRef = (id: string) => {
    let ref = rowRefs.current.get(id);
    if (!ref) {
      ref = { current: null };
      rowRefs.current.set(id, ref);
    }
    return ref;
  };

  // The rail draws no menu, so collapsing it closes one that was open.
  useEffect(() => {
    if (collapsed) setOpenId(null);
  }, [collapsed]);

  const unpinRow = (id: string, label: string, index: number) => {
    const container = containerRef.current;
    const neighbour = pinned[index + 1] ?? pinned[index - 1];
    const sidebar = container?.closest('.sidebar__body') ?? container;
    const fallback = container
      ? buttonBefore(container.closest<HTMLElement>('section') ?? container)
      : null;
    // Said, and focus moved, only if the change was sent; the announcement
    // waits for the Station to confirm it, and a failed write says nothing.
    const sent = unpin(id, () => announcePin(`${label} unpinned`));
    // The row leaves the page, so focus goes to the row beside it, or to the
    // last control above the list. After the commit, so the menu's own focus
    // return has already run.
    if (sent)
      requestAnimationFrame(() => {
        const next =
          neighbour &&
          sidebar?.querySelector<HTMLElement>(
            `[data-pinned-id="${neighbour.id}"] .sidebar__project-btn`,
          );
        (next ?? fallback)?.focus();
      });
  };

  const moveRow = (
    id: string,
    label: string,
    index: number,
    direction: 'up' | 'down',
  ) => {
    move(id, direction, () =>
      announcePin(
        `${label} moved to position ${index + (direction === 'up' ? 0 : 2)} of ${pinned.length}`,
      ),
    );
  };

  const menuFor = (
    entry: SidebarPin,
    index: number,
  ): readonly AnchoredMenuAction[] => [
    {
      id: 'unpin',
      label: 'Unpin from sidebar',
      icon: <PinMark />,
      unavailable: !!unavailableReason,
      onSelect: () => unpinRow(entry.id, entry.label, index),
    },
    {
      id: 'up',
      label: 'Move up',
      icon: <ArrowUpGlyph />,
      unavailable: !!unavailableReason,
      disabled: index === 0,
      onSelect: () => moveRow(entry.id, entry.label, index, 'up'),
    },
    {
      id: 'down',
      label: 'Move down',
      icon: <ArrowDownGlyph />,
      unavailable: !!unavailableReason,
      disabled: index === pinned.length - 1,
      onSelect: () => moveRow(entry.id, entry.label, index, 'down'),
    },
  ];

  const renderRow = (entry: SidebarPin, index: number) => (
    <PinnedRow
      key={entry.id}
      entry={entry}
      item={items?.get(entry.id)}
      agent={entry.orbitId ? byId.get(entry.orbitId) : undefined}
      current={
        entry.orbitId ? activePath === entry.route : currentItem === entry.id
      }
      collapsed={collapsed}
      isMobile={isMobile}
      open={openId === entry.id}
      rowRef={rowRef(entry.id)}
      menuItems={menuFor(entry, index)}
      menuNote={unavailableReason ?? undefined}
      onSelect={() => {
        navigate(entry.route);
        if (isMobile) onAfterNavigate?.();
      }}
      onOpenRequest={(open) => setOpenId(open ? entry.id : null)}
      onContextMenu={(event) => {
        // The rail draws no menu to open.
        if (collapsed || wantsNativeContextMenu(event)) return;
        event.preventDefault();
        setOpenId(entry.id);
      }}
    />
  );

  return (
    <div className="sidebar__pinned" ref={containerRef}>
      {pinned.map(renderRow)}
    </div>
  );
}
