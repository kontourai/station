import { parseEngineId } from '@kontourai/station-contracts/agent-identity';
import { resolveEngineCapabilityMatrix } from '@kontourai/station-contracts/engine-capability-matrix';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import { useOrchestrationSessionsQuery } from '@kontourai/station-sdk';
import {
  applyReturnFocus,
  captureReturnFocus,
} from '@kontourai/station-shared/return-focus';
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { stationPartitionKey } from '../../connections/station-state';
import { childWorkGlobalStore } from '../../contexts/child-work-global-store';
import {
  childWorkResultText,
  childWorkStatusLabel,
  childWorkSummaryLabel,
  formatChildWorkElapsed,
} from '../../utils/child-work-display';
import { parseEpochMs } from '../../utils/parseEpochMs';
import { Button } from '../Button';
import type { ChildInstructionDrafts } from '../chat/ChildWorkInstructionPanel';
import type { ChildTranscriptInstructions } from '../chat/childInstructionTimeline';
import { LazyChildWorkInstructionPanel } from '../chat/LazyChildWorkInstructionPanel';
import { ConversationConnectionProvider } from '../conversation/ConversationConnectionContext';
import { registerDialogHistory } from '../dialog-history';
import { ArrowLeftGlyph } from '../icons/Glyph';
import { LazyBoundary } from '../LazyBoundary';
import { SkeletonBlock } from '../state';
import {
  type AskParent,
  ChildChatContext,
  type ChildChatController,
  ChildChatCoveredContext,
  ChildChatPresentationContext,
  type ChildChatTarget,
} from './ChildChatNavigationContext';
import './ChildChatNavigation.css';

const loadEngineTranscript = () =>
  import('../../workspace-panes/agents/ChildWorkTranscript').then((module) => ({
    default: module.ChildWorkTranscript,
  }));
const loadSessionTranscript = () =>
  import('../conversation/ConversationReader').then((module) => ({
    default: module.SessionConversationReader,
  }));

/** A stack belongs to one mounted chat pane. Ancestor readers remain mounted. */
export function ChildChatNavigation({
  rootKey,
  title,
  children,
  initialChild,
  controllerRef,
  onCoveredChange,
  onBeforeChildOpen,
  onInitialChildConsumed,
  onSearchChats,
  dockOutlet = false,
  openDelegate,
  writableParent,
}: {
  openDelegate?: (threadId: string) => void;
  dockOutlet?: boolean;
  writableParent?: {
    ask?: AskParent;
    threadId: string;
    apiBase: string;
    authorityKey: string;
  };
  rootKey: string;
  title: string;
  children: ReactNode;
  initialChild?: ChildChatTarget;
  onCoveredChange?: (covered: boolean) => void;
  onBeforeChildOpen?: () => void;
  onInitialChildConsumed?: () => void;
  onSearchChats?: (trigger: HTMLElement) => void;
  controllerRef?: RefObject<ChildChatController | null>;
}) {
  const [state, setState] = useState<{
    root: string;
    entries: ChildChatTarget[];
  }>({ root: rootKey, entries: initialChild ? [initialChild] : [] });
  // A different parent or Station owns a different draft namespace.
  // biome-ignore lint/correctness/useExhaustiveDependencies: rootKey scopes the child draft lifetime.
  const drafts = useMemo<ChildInstructionDrafts>(() => new Map(), [rootKey]);
  const entries = state.root === rootKey ? state.entries : [];
  const covered = entries.length > 0;
  useLayoutEffect(() => {
    onCoveredChange?.(covered);
  }, [onCoveredChange, covered]);
  const root = useRef(rootKey);
  root.current = rootKey;
  const initial = useRef<ChildChatTarget | undefined>(undefined);
  const consumeInitial = useRef(onInitialChildConsumed);
  consumeInitial.current = onInitialChildConsumed;
  useLayoutEffect(() => {
    if (!initialChild) {
      initial.current = undefined;
      return;
    }
    if (initial.current === initialChild) return;
    initial.current = initialChild;
    setState({ root: rootKey, entries: [initialChild] });
    consumeInitial.current?.();
  }, [initialChild, rootKey]);
  const pop = (index: number) => {
    const focus = captureReturnFocus(entries[index]?.returnFocus ?? null);
    setState({ root: rootKey, entries: entries.slice(0, index) });
    requestAnimationFrame(() => applyReturnFocus(focus));
  };
  const push = (target: ChildChatTarget) => {
    if (
      target.delegated &&
      openDelegate &&
      !target.connection.record &&
      (!target.connection.station ||
        target.connection.station.routeKind === 'host') &&
      target.connection.requestScope?.isCurrent() === true
    ) {
      openDelegate(target.threadId);
      return;
    }
    onBeforeChildOpen?.();
    setState((current) => ({
      root: root.current,
      entries: [
        ...(current.root === root.current ? current.entries : []),
        {
          ...target,
          returnFocus:
            target.returnFocus ??
            (document.activeElement instanceof HTMLElement
              ? document.activeElement
              : undefined),
        },
      ],
    }));
  };
  useLayoutEffect(() => {
    if (!controllerRef) return;
    controllerRef.current = {
      open: push,
      reset: () => {
        initial.current = initialChild;
        setState({ root: root.current, entries: [] });
        if (initialChild) consumeInitial.current?.();
      },
    };
    return () => {
      controllerRef.current = null;
    };
  });
  const popRef = useRef(pop);
  popRef.current = pop;
  const shell = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = shell.current;
    if (!entries.length || !element) return;
    element.focus();
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      popRef.current(entries.length - 1);
    };
    element.addEventListener('keydown', onEscape);
    return () => element.removeEventListener('keydown', onEscape);
  }, [entries.length]);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const trail = covered ? (
    <nav
      data-no-dock-drag=""
      className="child-chat-trail"
      aria-label="Chat breadcrumb"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault();
          event.stopPropagation();
          pop(entries.length - 1);
        }
      }}
    >
      {/* The phone's way back; on a wider bar the parent's own crumb is. */}
      <Button
        variant="ghost"
        className="child-chat-trail__back"
        onClick={() => pop(entries.length - 1)}
        aria-label="Back to parent chat"
      >
        <ArrowLeftGlyph />
      </Button>
      {[{ title }, ...entries].map((entry, index) => (
        <span className="child-chat-trail__segment" key={index}>
          {index > 0 && (
            <span className="child-chat-trail__separator" aria-hidden="true">
              /
            </span>
          )}
          {index < entries.length ? (
            <Button variant="ghost" onClick={() => pop(index)}>
              <span className="child-chat-trail__label">{entry.title}</span>
            </Button>
          ) : onSearchChats ? (
            <Button
              variant="ghost"
              aria-current="page"
              aria-label={`Switch chat: ${entry.title}`}
              aria-haspopup="dialog"
              onClick={(event) => onSearchChats(event.currentTarget)}
            >
              <span className="child-chat-trail__label">{entry.title}</span>
            </Button>
          ) : (
            <span aria-current="page">{entry.title}</span>
          )}
        </span>
      ))}
    </nav>
  ) : null;
  const pane =
    entries.length > 0 ? (
      <div
        className="child-chat-pane"
        ref={shell}
        tabIndex={-1}
        onTouchStart={(event) => {
          const point = event.touches[0];
          touch.current =
            point && point.clientX < 44
              ? { x: point.clientX, y: point.clientY }
              : null;
        }}
        onTouchEnd={(event) => {
          const point = event.changedTouches[0];
          const start = touch.current;
          touch.current = null;
          if (
            point &&
            start &&
            point.clientX - start.x > 80 &&
            Math.abs(point.clientY - start.y) < 60
          )
            pop(entries.length - 1);
        }}
      >
        {entries.map((entry, index) => (
          <div
            className="child-chat-pane__reader"
            hidden={index !== entries.length - 1}
            inert={index !== entries.length - 1}
            key={`${index}:${entry.threadId}:${entry.childId ?? ''}`}
          >
            <ChildHistoryLayer close={() => popRef.current(index)} />
            <ConversationConnectionProvider
              value={{ ...entry.connection, record: { readOnly: true } }}
            >
              <div
                className="child-chat-pane__origin"
                // In the dock the header's breadcrumb is the way back.
                hidden={dockOutlet}
              >
                <Button variant="ghost" onClick={() => pop(index)}>
                  <ArrowLeftGlyph /> Subagent of{' '}
                  {index === 0 ? title : entries[index - 1].title}
                </Button>
              </div>
              <LiveChildReader
                entry={entry}
                drafts={drafts}
                index={index}
                parent={{
                  open: () => pop(index),
                  title: index === 0 ? title : entries[index - 1].title,
                  ask: writableParent?.ask,
                }}
                mayInstruct={
                  index === 0 &&
                  !entry.connection.record &&
                  !!writableParent &&
                  writableParent.threadId === entry.threadId &&
                  writableParent.apiBase === entry.connection.apiBase &&
                  writableParent.authorityKey ===
                    entry.connection.requestScope?.authorityKey
                }
              />
            </ConversationConnectionProvider>
          </div>
        ))}
      </div>
    ) : null;
  return (
    <ChildChatContext.Provider value={push}>
      <ChildChatCoveredContext.Provider value={covered}>
        <ChildChatPresentationContext.Provider
          value={{ trail, pane, currentChild: entries.at(-1) }}
        >
          <div
            className="child-chat-root"
            hidden={!dockOutlet && covered}
            inert={!dockOutlet && covered}
          >
            {children}
          </div>
          {!dockOutlet && (
            <>
              {trail}
              {pane}
            </>
          )}
        </ChildChatPresentationContext.Provider>
      </ChildChatCoveredContext.Provider>
    </ChildChatContext.Provider>
  );
}

function ChildHistoryLayer({ close }: { close: () => void }) {
  const id = useId();
  const latest = useRef(close);
  latest.current = close;
  useEffect(
    () => registerDialogHistory(`child-chat-${id}`, () => latest.current()),
    [id],
  );
  return null;
}

function LiveChildReader({
  entry,
  index,
  parent: parentActions,
  mayInstruct,
  drafts,
}: {
  drafts: ChildInstructionDrafts;
  entry: ChildChatTarget;
  index: number;
  parent: { title: string; open: () => void; ask?: AskParent };
  mayInstruct: boolean;
}) {
  const read = useCallback(
    () =>
      childWorkGlobalStore.getPartition(
        stationPartitionKey(
          entry.connection.station ?? entry.connection.apiBase,
        ),
      ),
    [entry.connection.station, entry.connection.apiBase],
  );
  const global = useSyncExternalStore(
    childWorkGlobalStore.subscribe,
    read,
    read,
  );
  const observed = Object.values(global.registry.items).find(
    (item) =>
      item.reporterThreadId === entry.threadId &&
      item.childId === entry.childId,
  );
  const [observe, setObserve] = useState(true);
  // The instructions the panel below sent, drawn in the transcript above it.
  const [instructions, setInstructions] =
    useState<ChildTranscriptInstructions | null>(null);
  const sessions = useOrchestrationSessionsQuery(
    {
      readTarget: entry.connection.station,
      enabled: observe,
      // An external child intent may be newer than the cached parent inventory.
      refetchOnMount: 'always',
      retry: false,
    },
    entry.connection.requestScope,
  );
  const parent = sessions.data?.find(
    (session) => session.threadId === entry.threadId,
  );
  const reported = parent?.childWork?.children;
  const reportedItem =
    reported?.observability === 'reported'
      ? [...reported.running, ...(reported.settled ?? [])].find(
          (item) => item.childId === entry.childId,
        )
      : undefined;
  const item =
    observed?.status !== 'running' && observed
      ? observed
      : reportedItem?.status !== 'running' && reportedItem
        ? reportedItem
        : (observed ?? reportedItem);
  const running = entry.childId
    ? item?.status === 'running'
    : parent?.childWork?.asChild?.status === 'running';
  useEffect(() => {
    if (sessions.isSuccess || observed) setObserve(running);
  }, [running, sessions.isSuccess, observed]);
  const revision = JSON.stringify(item ?? parent?.childWork?.asChild ?? null);
  const engine = parseEngineId(entry.engineId ?? parent?.provider);
  const control = resolveEngineCapabilityMatrix(null, {
    engineId: engine ?? undefined,
  }).subagentControl;
  const identity = [engine && engineDisplayLabel(engine), item?.model?.id]
    .filter(Boolean)
    .join(' · ');
  const start = parseEpochMs(item?.startedAt);
  const end = parseEpochMs(item?.endedAt);
  const duration =
    start !== undefined && end !== undefined && end >= start
      ? end - start
      : item?.usage?.durationMs;
  const result =
    item && !running && childWorkResultText(item, item.title ?? entry.title);
  return entry.childId ? (
    <>
      <div className="child-chat-pane__history">
        <LazyBoundary
          load={loadEngineTranscript}
          componentProps={{
            id: `child-chat-${index}`,
            threadId: entry.threadId,
            childId: entry.childId,
            title: item?.title ?? entry.title,
            engineId: entry.engineId ?? parent?.provider,
            running,
            revision,
            instructions: instructions ?? undefined,
          }}
          pending={<SkeletonBlock count={2} label="Reading subagent" />}
        />
      </div>
      {item ? (
        <LazyChildWorkInstructionPanel
          key={JSON.stringify([
            entry.connection.station?.runtimeKey,
            entry.connection.requestScope?.authorityKey,
            entry.threadId,
            entry.childId,
          ])}
          threadId={entry.threadId}
          childId={entry.childId}
          turnId={item.controls?.steer?.turnId}
          running={running}
          statusLabel={
            item.status === 'completed' &&
            !item.cutOff &&
            duration !== undefined
              ? 'Completed in ' + formatChildWorkElapsed(duration)
              : childWorkStatusLabel(item)
          }
          name={item.title || entry.title}
          historyAvailable={!!item.transcript || !!item.controls?.steer}
          composer={{
            run: {
              engineId: engine ?? undefined,
              engineLabel: engine
                ? (engineDisplayLabel(engine) ?? undefined)
                : undefined,
              model: item.model?.id,
              images: item.controls?.steer?.images === true,
            },
            result: result
              ? {
                  label: childWorkSummaryLabel(item?.result?.source),
                  text: result,
                }
              : undefined,
            parent: {
              ...parentActions,
              ask:
                mayInstruct &&
                control.state === 'wired' &&
                control.askThroughParent &&
                !item.controls?.steer
                  ? parentActions.ask
                  : undefined,
            },
            canContinue: mayInstruct,
            drafts,
            onInstructions: setInstructions,
          }}
        />
      ) : (
        <div className="child-chat-pane__record">
          {identity && `${identity} · `}View only
          <Button size="sm" variant="secondary" onClick={parentActions.open}>
            Open parent
          </Button>
        </div>
      )}
    </>
  ) : (
    <LazyBoundary
      load={loadSessionTranscript}
      componentProps={{
        session: { threadId: entry.threadId },
        agentLabel: entry.title,
        isStreaming: running,
      }}
      pending={<SkeletonBlock count={2} label="Reading delegate" />}
    />
  );
}
