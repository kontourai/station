import {
  closeProjectTerminal,
  closeProjectTerminalSession,
  listProjectTerminalScripts,
  openOrAdoptProjectShell,
  runProjectTerminalScript,
  type TerminalSessionRecord,
} from '@kontourai/station-sdk';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { useProject } from '../../contexts/ProjectsContext';
import {
  type ACPConnectionInfo,
  useACPConnections,
} from '../../hooks/useACPConnections';
import { Button } from '../Button';
import { ErrorState, SkeletonBlock } from '../state';
import { CodingTerminalPanel } from './CodingTerminalPanel';
import { useProjectShellRequest } from './terminalShellRequest';
import './CodingLayout.css';
import { userFacingErrorMessage } from '../../utils/errorText';
import { isPlainRecord } from '../../utils/isRecord';
import { releaseTerminalProject } from '../../workspace-panes/page-chat';
import { TerminalStays } from '../../workspace-panes/TerminalStays';
import { NewTerminalModal } from './NewTerminalModal';
import { useTerminalSessionStore } from './terminalSessionStore';
import type { TerminalTab } from './types';
import { buildNewTerminalItems } from './utils';

export interface CodingTerminalPaneProps {
  id?: string;
  role?: React.AriaRole;
  'aria-labelledby'?: string;
  hidden?: boolean;
  /** `pane` delegates placement and visibility to Workspace Pane host. */
  presentation?: 'layout' | 'pane';
  terminalOpen?: boolean;
  onDragStart?: (event: React.MouseEvent) => void;
  onDragStartToOpen?: (event: React.MouseEvent) => void;
  onToggleOpen?: () => void;
  projectSlug: string;
  workingDir: string;
  /**
   * The server scope the terminals run in: the Project's (the default), or
   * one conversation's (`conversation:<id>`). Fixed for the life of the pane;
   * a caller that changes it keys the pane by it.
   */
  bindingKey?: string;
  /** A host's own control, after the strip's "+". */
  stripAction?: ReactNode;
  /** A line between the strip and the shell (`TerminalPlace`). */
  place?: ReactNode;
}

/**
 * "The reader closed the last terminal", per Project: closing Project A's
 * last shell says nothing about Project B, whose empty panel still opens one.
 */
function closedLastTerminalKey(projectSlug: string): string {
  return `coding-terminal-closed-last:${projectSlug}`;
}
function readClosedLastTerminal(projectSlug: string): boolean {
  try {
    return sessionStorage.getItem(closedLastTerminalKey(projectSlug)) === '1';
  } catch {
    return false;
  }
}
function writeClosedLastTerminal(projectSlug: string, closed: boolean) {
  const key = closedLastTerminalKey(projectSlug);
  try {
    if (closed) sessionStorage.setItem(key, '1');
    else sessionStorage.removeItem(key);
  } catch {
    /* Storage is optional presentation state. */
  }
}

const LEGACY_TABS_KEY = 'coding-terminal-tabs';
const LEGACY_ACTIVE_KEY = 'coding-terminal-active-tab';
const tabsKey = (projectSlug: string) =>
  `coding-terminal-tabs:v2:${projectSlug}`;
const activeKey = (projectSlug: string) =>
  `coding-terminal-active-tab:v2:${projectSlug}`;

function isSavedId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isTabPresentation(
  value: unknown,
): value is TabPresentation & Record<string, unknown> {
  return (
    isPlainRecord(value) &&
    (value.tabId === undefined || isSavedId(value.tabId)) &&
    (value.label === undefined || typeof value.label === 'string') &&
    (value.mode === undefined ||
      value.mode === 'chat' ||
      value.mode === 'terminal') &&
    (value.agentSlug === undefined || isSavedId(value.agentSlug)) &&
    (value.dismissed === undefined || value.dismissed === true)
  );
}

// A tab without a session can open a new shell. Never turn a damaged
// session reference into a request to open one.
function isSavedTab(tab: unknown): tab is TerminalTab {
  if (
    !isTabPresentation(tab) ||
    !isSavedId(tab.id) ||
    typeof tab.label !== 'string' ||
    (tab.terminalId !== undefined && !isSavedId(tab.terminalId)) ||
    (tab.legacyTerminalId !== undefined && !isSavedId(tab.legacyTerminalId)) ||
    (tab.connectionId !== undefined && !isSavedId(tab.connectionId)) ||
    (tab.agentMode !== undefined && typeof tab.agentMode !== 'string')
  )
    return false;
  if (tab.type === 'shell') return true;
  if (tab.type === 'script') return tab.terminalId !== undefined;
  if (tab.type !== 'agent') return false;
  if (tab.terminalId !== undefined) return true;
  return tab.mode === 'chat' ? !!tab.agentSlug : !!tab.connectionId;
}

function parseSavedTabs(
  raw: string,
): (TerminalTab & { shell?: unknown; shellArgs?: unknown })[] {
  const tabs: unknown = JSON.parse(raw);
  return Array.isArray(tabs) ? tabs.filter(isSavedTab) : [];
}

/**
 * Tabs saved before the terminal socket (#3994) named a client-chosen id and,
 * for agent tabs, a client-chosen program. They are read once, into the first
 * Project that opens its terminal, then removed: each keeps its label and its
 * old id, whose owned history the next open imports, and never a program.
 */
function readSavedTabs(
  projectBinding: boolean,
  memory: string,
): {
  tabs: TerminalTab[];
  active: string;
} {
  try {
    const saved = sessionStorage.getItem(tabsKey(memory));
    if (saved !== null)
      return {
        tabs: parseSavedTabs(saved),
        active: sessionStorage.getItem(activeKey(memory)) ?? '',
      };
    // They were the Project's, never one conversation's.
    if (!projectBinding) return { tabs: [], active: '' };
    const legacy = sessionStorage.getItem(LEGACY_TABS_KEY);
    const active = sessionStorage.getItem(LEGACY_ACTIVE_KEY) ?? '';
    sessionStorage.removeItem(LEGACY_TABS_KEY);
    sessionStorage.removeItem(LEGACY_ACTIVE_KEY);
    if (!legacy) return { tabs: [], active: '' };
    const tabs = parseSavedTabs(legacy).map(
      ({ shell: _shell, shellArgs: _shellArgs, ...tab }) => ({
        ...tab,
        ...((tab.type === 'shell' || tab.mode === 'terminal') && {
          legacyTerminalId: tab.id,
        }),
      }),
    );
    return { tabs, active };
  } catch {
    return { tabs: [], active: '' };
  }
}

/**
 * What this browser tab remembers about a server session's tab: its React
 * key (so the view that opened it keeps its renderer), a rename, and an agent
 * tab's chat/terminal choice. Everything else is the server's.
 */
type TabPresentation = {
  tabId?: string;
  label?: string;
  mode?: TerminalTab['mode'];
  agentSlug?: string;
  /** An ended script's tab the reader closed. */
  dismissed?: true;
};
type Presentation = Readonly<Record<string, TabPresentation>>;

const presentationKey = (projectSlug: string) =>
  `coding-terminal-tab-presentation:v1:${projectSlug}`;

function readSaved(
  projectBinding: boolean,
  memory: string,
): {
  local: TerminalTab[];
  presentation: Presentation;
  active: string;
} {
  const { tabs, active } = readSavedTabs(projectBinding, memory);
  const presentation: Record<string, TabPresentation> = Object.create(null);
  try {
    const saved: unknown = JSON.parse(
      sessionStorage.getItem(presentationKey(memory)) ?? '{}',
    );
    if (isPlainRecord(saved))
      for (const [id, entry] of Object.entries(saved))
        if (isTabPresentation(entry)) presentation[id] = entry;
  } catch {
    /* Storage is optional presentation state. */
  }
  const local: TerminalTab[] = [];
  for (const tab of tabs) {
    if (!tab.terminalId) local.push(tab);
    else
      presentation[tab.terminalId] ??= {
        tabId: tab.id,
        label: tab.label,
        ...(tab.mode && { mode: tab.mode }),
        ...(tab.agentSlug && { agentSlug: tab.agentSlug }),
      };
  }
  return { local, presentation, active };
}

/**
 * Each shell's "Shell N": the stable number the server stored when it opened
 * (#3994), so evicting the oldest ended sessions renames no other. A host
 * that predates stored numbers is numbered by place in its list.
 */
function shellNumbers(
  records: readonly TerminalSessionRecord[],
): Map<string, number> {
  const numbers = new Map<string, number>();
  let place = 0;
  for (const record of records) {
    if (record.launch?.kind === 'agent' || record.kind === 'command') continue;
    place += 1;
    numbers.set(record.terminalId, record.ordinal ?? place);
  }
  return numbers;
}

/**
 * The binding's running sessions as tabs. Default names come from the
 * server, so every view and device names a shell alike and closing one
 * renames no other.
 */
function sessionTabs(
  records: readonly TerminalSessionRecord[],
  presentation: Presentation,
): TerminalTab[] {
  const numbers = shellNumbers(records);
  // Each script's newest run, so earlier ended runs do not pile up as tabs.
  const latestRun = new Map<string, string>();
  for (const record of records)
    if (record.launch?.kind === 'script')
      latestRun.set(record.launch.name, record.terminalId);
  return records.flatMap((record): TerminalTab[] => {
    const agent = record.launch?.kind === 'agent' ? record.launch : undefined;
    const shown = presentation[record.terminalId] ?? {};
    const id = shown.tabId ?? `term-${record.terminalId}`;
    // A script's run stays after it ends, with how it ended, until it is
    // closed or the script runs again.
    if (record.launch?.kind === 'script')
      return shown.dismissed ||
        (record.status !== 'running' &&
          record.status !== 'starting' &&
          latestRun.get(record.launch.name) !== record.terminalId)
        ? []
        : [
            {
              id,
              type: 'script',
              label: shown.label ?? record.launch.name,
              terminalId: record.terminalId,
              status: record.status,
              ...(record.exitCode !== undefined && {
                exitCode: record.exitCode,
              }),
            },
          ];
    if (
      record.kind === 'command' ||
      (record.status !== 'running' && record.status !== 'starting')
    )
      return [];
    if (agent)
      return [
        {
          id,
          type: 'agent',
          label: shown.label ?? `Agent: ${agent.mode}`,
          mode: shown.mode ?? 'terminal',
          agentMode: agent.mode,
          connectionId: agent.connectionId,
          terminalId: record.terminalId,
          ...(shown.agentSlug && { agentSlug: shown.agentSlug }),
        },
      ];
    return [
      {
        id,
        type: 'shell',
        label: shown.label ?? `Shell ${numbers.get(record.terminalId)}`,
        terminalId: record.terminalId,
      },
    ];
  });
}

/**
 * The terminal's tab/session actions remain domain-owned while
 * WorkspacePaneHost controls placement. The server's session list for the
 * Project binding is the tab source, read through one shared query so every
 * view of it on this page shows the same tabs: a tab names a server session
 * id, and sessions opened on another of the operator's devices appear here
 * too. Only a tab whose session is not open yet (or a chat-only agent tab) is
 * this view's own.
 */
export function CodingTerminalPane(props: CodingTerminalPaneProps) {
  const { apiBase, connectionId } = useApiBase();
  const { project, isLoading } = useProject(props.projectSlug);
  if (!project?.id)
    return isLoading ? (
      <SkeletonBlock count={2} label="Loading terminals" />
    ) : (
      <ErrorState
        variant="compact"
        title="Project unavailable"
        description="Check the connection or open another Project."
      />
    );
  const binding = props.bindingKey ?? 'project';
  const memory = JSON.stringify([
    apiBase,
    connectionId,
    project.id,
    props.projectSlug,
    binding,
  ]);
  // Local tabs and a late open belong to the binding that requested them.
  return (
    <BoundTerminalPane
      key={memory}
      {...props}
      projectId={project.id}
      memory={memory}
    />
  );
}

/** Claim older, slug-only presentation once, including the closed-last choice. */
function restoreBinding(
  memory: string,
  previous: string,
  projectBinding: boolean,
) {
  try {
    for (const key of [
      closedLastTerminalKey,
      activeKey,
      presentationKey,
      tabsKey,
    ]) {
      const value = sessionStorage.getItem(key(previous));
      if (value === null) continue;
      if (sessionStorage.getItem(key(memory)) === null)
        sessionStorage.setItem(key(memory), value);
      sessionStorage.removeItem(key(previous));
    }
  } catch {
    // A blocked storage area cannot be used to open another binding's tabs.
  }
  return readSaved(projectBinding, memory);
}

function BoundTerminalPane({
  projectId,
  memory,
  presentation: placement = 'layout',
  terminalOpen = true,
  onDragStart,
  onDragStartToOpen,
  onToggleOpen,
  projectSlug,
  workingDir,
  bindingKey = 'project',
  stripAction,
  ...panelProps
}: CodingTerminalPaneProps & { projectId: string; memory: string }) {
  // What this browser tab remembers is per binding: closing one chat's last
  // shell says nothing about another's.
  // And per Station: two of them can hold a conversation with one id.
  const { apiBase, connectionId } = useApiBase();
  const previous =
    bindingKey === 'project'
      ? projectSlug
      : [connectionId ?? apiBase, projectSlug, bindingKey].join(':');
  const [initial] = useState(() =>
    restoreBinding(memory, previous, bindingKey === 'project'),
  );
  const [localTabs, setLocalTabs] = useState<TerminalTab[]>(initial.local);
  const [presentation, setPresentation] = useState<Presentation>(
    initial.presentation,
  );
  const [activeTabId, setActiveTabId] = useState<string>(initial.active);
  const store = useTerminalSessionStore();
  const queryClient = useQueryClient();
  const sessionsKey = useMemo(
    () => [
      'coding-terminal-sessions',
      apiBase,
      connectionId ?? '',
      projectId,
      bindingKey,
    ],
    [apiBase, bindingKey, connectionId, projectId],
  );
  const sessions = useQuery({
    queryKey: sessionsKey,
    queryFn: () => store.list({ projectId, bindingKey }),
    retry: false,
    // A running script's tab shows how it ended once it does.
    refetchInterval: (query) =>
      query.state.data?.some(
        (record) =>
          record.launch?.kind === 'script' &&
          (record.status === 'running' || record.status === 'starting'),
      )
        ? 2_000
        : false,
  });
  // The script runner: the Project's package scripts. A host without the
  // runner answers none.
  const scripts = useQuery({
    queryKey: [
      'coding-terminal-scripts',
      apiBase,
      connectionId ?? '',
      projectId,
      projectSlug,
      bindingKey,
    ],
    queryFn: () =>
      listProjectTerminalScripts(apiBase, projectSlug, undefined, bindingKey),
    retry: false,
    staleTime: 30_000,
  });
  const projectScripts = scripts.data?.scripts ?? [];
  const listed = sessions.isSuccess;
  const records = sessions.data ?? [];
  const serverTabs = sessionTabs(records, presentation);
  const shellsOpened = Math.max(0, ...shellNumbers(records).values());
  let pendingShells = 0;
  const tabs = [
    ...serverTabs,
    ...localTabs
      .filter((tab) => !serverTabs.some((shown) => shown.id === tab.id))
      .map((tab) =>
        tab.type === 'shell' && !tab.label
          ? { ...tab, label: `Shell ${shellsOpened + ++pendingShells}` }
          : tab,
      ),
  ];
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const localTabsRef = useRef(localTabs);
  localTabsRef.current = localTabs;
  const shownTabId = tabs.some((tab) => tab.id === activeTabId)
    ? activeTabId
    : (tabs.at(-1)?.id ?? '');

  const { data: acpConnections, isPending: connectionsPending } =
    useACPConnections();
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [showNewTerminal, setShowNewTerminal] = useState(false);
  // With the shell the only kind of terminal there is, "new terminal" is a
  // shell: no picker with one option (design audit U7). While the agent
  // connections are still loading the answer is not known, so the picker
  // stays the way until it is.
  const shellIsTheOnlyKind =
    !connectionsPending &&
    buildNewTerminalItems(acpConnections || [], '', []).every(
      (item) => item.type === 'shell',
    );
  const [closingTabIds, setClosingTabIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [closeErrors, setCloseErrors] = useState<
    Readonly<Record<string, string>>
  >({});
  const [scriptError, setScriptError] = useState<string | null>(null);

  useEffect(() => {
    try {
      sessionStorage.setItem(tabsKey(memory), JSON.stringify(localTabs));
      sessionStorage.setItem(
        presentationKey(memory),
        JSON.stringify(presentation),
      );
      sessionStorage.setItem(activeKey(memory), activeTabId);
    } catch {
      /* Storage is optional presentation state. */
    }
  }, [activeTabId, localTabs, memory, presentation]);

  // A session the server no longer retains takes its presentation with it.
  useEffect(() => {
    if (!sessions.data) return;
    const known = new Set(sessions.data.map((record) => record.terminalId));
    setPresentation((current) =>
      Object.keys(current).every((terminalId) => known.has(terminalId))
        ? current
        : Object.fromEntries(
            Object.entries(current).filter(([terminalId]) =>
              known.has(terminalId),
            ),
          ),
    );
  }, [sessions.data]);

  const recordOpened = useCallback(
    (tabId: string, terminalId: string) => {
      const tab = localTabsRef.current.find((local) => local.id === tabId);
      if (!tab) return;
      setPresentation((current) => ({
        ...current,
        [terminalId]: {
          tabId,
          ...(tab.label && { label: tab.label }),
          ...(tab.mode && { mode: tab.mode }),
          ...(tab.agentSlug && { agentSlug: tab.agentSlug }),
        },
      }));
      queryClient.setQueryData<TerminalSessionRecord[]>(
        sessionsKey,
        (current = []) =>
          current.some((record) => record.terminalId === terminalId)
            ? current
            : [
                ...current,
                {
                  terminalId,
                  projectId,
                  bindingKey,
                  status: 'running',
                  createdAt: Date.now(),
                  launch:
                    tab.type === 'agent' && tab.connectionId
                      ? {
                          kind: 'agent',
                          connectionId: tab.connectionId,
                          mode: tab.agentMode || tab.agentSlug || '',
                        }
                      : { kind: 'shell' },
                  // Until the list is read again, the name it was shown with.
                  ...(tab.type === 'shell' &&
                    /^Shell \d+$/.test(tab.label) && {
                      ordinal: Number(tab.label.slice(6)),
                    }),
                },
              ],
      );
      setLocalTabs((current) => current.filter((local) => local.id !== tabId));
      void queryClient.invalidateQueries({ queryKey: sessionsKey });
    },
    [bindingKey, projectId, queryClient, sessionsKey],
  );

  const addTab = useCallback(
    (type: 'shell' | 'agent', agentSlug?: string, connectionId?: string) => {
      const id = `term-${Date.now()}`;
      // A shell's name is its place in the server's list, given in render.
      const tab: TerminalTab = { id, type, label: '' };
      if (type === 'agent' && agentSlug) {
        const modeName =
          connectionId && agentSlug.startsWith(`${connectionId}-`)
            ? agentSlug.slice(connectionId.length + 1)
            : agentSlug;
        tab.label = `Agent: ${modeName}`;
        tab.agentSlug = agentSlug;
        tab.agentMode = modeName;
        tab.connectionId = connectionId;
        tab.mode = 'chat';
      }
      setLocalTabs((current) => [...current, tab]);
      setActiveTabId(id);
      writeClosedLastTerminal(memory, false);
    },
    [memory],
  );

  const openNewTerminal = () => {
    if (shellIsTheOnlyKind && projectScripts.length === 0) addTab('shell');
    else setShowNewTerminal(true);
  };

  const runScript = async (name: string) => {
    setScriptError(null);
    try {
      const { terminalId } = await runProjectTerminalScript(
        apiBase,
        projectSlug,
        name,
        undefined,
        bindingKey,
      );
      queryClient.setQueryData<TerminalSessionRecord[]>(
        sessionsKey,
        (current = []) => [
          ...current.filter((record) => record.terminalId !== terminalId),
          {
            terminalId,
            projectId,
            bindingKey,
            status: 'running',
            createdAt: Date.now(),
            kind: 'command',
            launch: { kind: 'script', name },
          },
        ],
      );
      setActiveTabId(`term-${terminalId}`);
      writeClosedLastTerminal(memory, false);
      void queryClient.invalidateQueries({ queryKey: sessionsKey });
    } catch (error) {
      setScriptError(`${name} did not start: ${userFacingErrorMessage(error)}`);
    }
  };

  // An open, empty terminal is a shell waiting to be asked for; it opens
  // one (U7). Once per mount, and never while the panel is closed, the
  // kinds are still unknown, or the server has not yet said which sessions
  // this binding already has: a second device or browser tab adopts those
  // rather than adding one. Closing the last tab leaves it closed.
  const shellOpened = useRef(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const open = placement === 'pane' ? true : terminalOpen;
  // An explicit "Open terminal" (`requestProjectShell`) has already chosen a
  // shell, so it opens one even where the pane would show its chooser, and
  // even into a pane that is already mounted — but still adopts a session
  // this binding already has rather than adding one.
  const takeShellRequest = useProjectShellRequest(projectSlug);
  useEffect(() => {
    if (!open || !listed) return;
    const requested = takeShellRequest?.();
    if (!requested && (shellOpened.current || !shellIsTheOnlyKind)) return;
    shellOpened.current = true;
    // "The reader closed the last terminal" is remembered in the browser
    // tab's session storage, keyed by Project, so a remount — a reload, a
    // crossing of the layout's fold — does not open a shell they just
    // closed, while another Project's empty panel still opens one. Opening
    // one again forgets it.
    if (tabs.length > 0) return;
    if (!requested && readClosedLastTerminal(memory)) return;
    // The server opens it, or answers with the shell another view or device
    // opened at the same moment: one shell, not two. A host without that
    // answer gets a local tab, which opens its shell through the socket.
    // Not cancelled by a re-render: once asked, the server's shell exists and
    // its tab must appear.
    setOpenError(null);
    void openOrAdoptProjectShell(apiBase, projectSlug, {
      cols: 80,
      rows: 24,
      bindingKey,
    })
      .then((opened) => {
        if (opened === null) {
          addTab('shell');
          return;
        }
        queryClient.setQueryData<TerminalSessionRecord[]>(
          sessionsKey,
          (current = []) =>
            current.some((record) => record.terminalId === opened.terminalId)
              ? current
              : [
                  ...current,
                  {
                    terminalId: opened.terminalId,
                    projectId,
                    bindingKey,
                    status: 'running',
                    createdAt: Date.now(),
                    launch: { kind: 'shell' },
                    ...(opened.ordinal !== undefined && {
                      ordinal: opened.ordinal,
                    }),
                  },
                ],
        );
        setActiveTabId(`term-${opened.terminalId}`);
        writeClosedLastTerminal(memory, false);
        void queryClient.invalidateQueries({ queryKey: sessionsKey });
      })
      // A failed response can mean the shell is already running. Only an
      // explicit compatibility answer above permits a socket open.
      .catch((error) => setOpenError(userFacingErrorMessage(error)));
  }, [
    addTab,
    apiBase,
    bindingKey,
    listed,
    memory,
    open,
    projectId,
    projectSlug,
    queryClient,
    sessionsKey,
    shellIsTheOnlyKind,
    takeShellRequest,
    tabs.length,
  ]);

  const removeClosedTab = (tab: TerminalTab) => {
    const current = tabsRef.current;
    const index = current.findIndex((candidate) => candidate.id === tab.id);
    const remaining = current.filter((candidate) => candidate.id !== tab.id);
    if (tab.terminalId) {
      // Ended, not removed: the list keeps it, so no other shell is renamed.
      queryClient.setQueryData<TerminalSessionRecord[]>(sessionsKey, (list) =>
        list?.map((record) =>
          record.terminalId === tab.terminalId
            ? { ...record, status: 'exited' }
            : record,
        ),
      );
      void queryClient.invalidateQueries({ queryKey: sessionsKey });
    }
    setLocalTabs((local) =>
      local.filter((candidate) => candidate.id !== tab.id),
    );
    if (remaining.length === 0) {
      setActiveTabId('');
      writeClosedLastTerminal(memory, true);
      releaseTerminalProject(projectSlug);
    } else if (tab.id === shownTabId) {
      setActiveTabId(remaining[Math.max(0, index - 1)]!.id);
    }
  };

  const closeTab = async (id: string) => {
    if (closingTabIds.has(id)) return;
    const tab = tabs.find((candidate) => candidate.id === id);
    if (!tab) return;
    // This user action is independent of whether the terminal renderer has
    // mounted or received a WebSocket snapshot. Keep the tab in view until
    // the project-bound service confirms the exact session was terminated.
    setClosingTabIds((current) => new Set(current).add(id));
    setCloseErrors((current) => {
      const { [id]: _cleared, ...remaining } = current;
      return remaining;
    });
    try {
      // A tab that never opened a session (or a chat-mode agent tab) has
      // nothing on the server to end, and neither has an ended script.
      const ended =
        tab.type === 'script' &&
        (tab.status === 'exited' || tab.status === 'failed');
      if (tab.terminalId && !ended)
        await (bindingKey === 'project'
          ? closeProjectTerminal(apiBase, projectSlug, tab.terminalId)
          : closeProjectTerminalSession(
              apiBase,
              projectSlug,
              tab.terminalId,
              bindingKey,
            ));
      // An ended script stays listed by the server; this view stops showing it.
      if (tab.type === 'script') updateTab(tab, { dismissed: true });
      removeClosedTab(tab);
    } catch (error) {
      setCloseErrors((current) => ({
        ...current,
        [id]:
          error instanceof Error
            ? userFacingErrorMessage(error)
            : 'Unable to close terminal',
      }));
    } finally {
      setClosingTabIds((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    }
  };

  /** A server tab's presentation, or a local tab itself, changed in place. */
  const updateTab = (tab: TerminalTab, patch: TabPresentation) => {
    if (tab.terminalId) {
      const terminalId = tab.terminalId;
      setPresentation((current) => ({
        ...current,
        [terminalId]: { ...current[terminalId], tabId: tab.id, ...patch },
      }));
    } else {
      setLocalTabs((current) =>
        current.map((local) =>
          local.id === tab.id ? { ...local, ...patch } : local,
        ),
      );
    }
  };

  const toggleTabMode = (tabId: string) => {
    const tab = tabs.find((candidate) => candidate.id === tabId);
    if (tab?.type !== 'agent') return;
    // The terminal mode names the connection and mode; the server resolves
    // its program and arguments (#3994). An open session is kept, and
    // reattached when the tab returns to its terminal.
    updateTab(tab, { mode: tab.mode === 'terminal' ? 'chat' : 'terminal' });
  };

  const canTogglePTY = (tab: TerminalTab): boolean =>
    tab.type === 'agent' &&
    Boolean(
      (acpConnections || []).find(
        (connection: ACPConnectionInfo) => connection.id === tab.connectionId,
      )?.interactive,
    );

  return (
    <>
      <TerminalStays projectSlug={projectSlug} />
      <CodingTerminalPanel
        {...panelProps}
        presentation={placement}
        terminalOpen={open}
        tabs={tabs}
        activeTabId={shownTabId}
        editingTabId={editingTabId}
        onDragStart={onDragStart}
        onDragStartToOpen={onDragStartToOpen}
        onToggleOpen={onToggleOpen}
        onSelectTab={setActiveTabId}
        onStartRename={setEditingTabId}
        onFinishRename={(id, label) => {
          const tab = tabs.find((candidate) => candidate.id === id);
          if (tab && label.trim()) updateTab(tab, { label: label.trim() });
          setEditingTabId(null);
        }}
        onCancelRename={() => setEditingTabId(null)}
        onCloseTab={closeTab}
        closingTabIds={closingTabIds}
        closeErrors={closeErrors}
        // The tab's badge reads the server's record of the new run.
        onTabRestarted={() =>
          void queryClient.invalidateQueries({ queryKey: sessionsKey })
        }
        notice={scriptError}
        onToggleTabMode={toggleTabMode}
        canTogglePTY={canTogglePTY}
        onOpenNewTerminal={openNewTerminal}
        onTerminalOpened={recordOpened}
        projectSlug={projectSlug}
        projectId={projectId}
        bindingKey={bindingKey}
        stripAction={stripAction}
        workingDir={workingDir}
        emptyStatus={
          sessions.isError ? (
            <ErrorState
              variant="compact"
              title="Terminals could not be listed"
              description={userFacingErrorMessage(sessions.error)}
              action={
                <Button size="sm" onClick={() => void sessions.refetch()}>
                  Retry
                </Button>
              }
            />
          ) : openError ? (
            <ErrorState
              variant="compact"
              title="Couldn’t confirm the terminal opened"
              description={openError}
              action={
                <Button
                  size="sm"
                  disabled={sessions.isFetching}
                  onClick={() => {
                    setOpenError(null);
                    void sessions.refetch();
                  }}
                >
                  Check again
                </Button>
              }
            />
          ) : !listed || sessions.isFetching ? (
            <SkeletonBlock count={2} label="Loading terminals" />
          ) : undefined
        }
      />
      {showNewTerminal && (
        <NewTerminalModal
          connections={acpConnections || []}
          scripts={projectScripts}
          onSelect={(type, slug, connectionId) => {
            if (type === 'script') {
              if (slug) void runScript(slug);
            } else addTab(type, slug, connectionId);
            setShowNewTerminal(false);
          }}
          onClose={() => setShowNewTerminal(false)}
        />
      )}
    </>
  );
}
