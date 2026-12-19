import { type SemanticTone } from '@kontourai/ui/react';
import { type ReactNode, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { isComposingKeyEvent } from '../../lib/isComposingKeyEvent';
import { nextTabIndex } from '../../utils/tab-navigation';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import { usePaneHeadSlots } from '../../workspace-panes/PaneHeadSlots';
import { ACPChatPanel } from '../acp-connections/ACPChatPanel';
import {
  AgentGlyph,
  ArrowDownGlyph,
  ArrowUpGlyph,
  EditGlyph,
  MessageGlyph,
  PlayGlyph,
} from '../icons/Glyph';
import { StatusChip } from '../StatusChip';
import { TerminalPanel } from './TerminalPanel';
import type { TerminalTab } from './types';

/** A script tab's run as a badge: how it is going, or how it ended. */
function scriptStatus(tab: TerminalTab): { text: string; tone: SemanticTone } {
  if (tab.status === 'failed') return { text: 'Failed', tone: 'negative' };
  if (tab.status === 'exited') {
    return typeof tab.exitCode === 'number'
      ? {
          text: `Exit ${tab.exitCode}`,
          tone: tab.exitCode === 0 ? 'positive' : 'negative',
        }
      : { text: 'Ended', tone: 'neutral' };
  }
  return { text: WORK_STATUS_WORDS.working, tone: 'active' };
}

/** Said in the terminal once its script has ended. */
function scriptEndedText(tab: TerminalTab): string {
  if (tab.status === 'failed') return `${tab.label} failed.`;
  return typeof tab.exitCode === 'number'
    ? `${tab.label} exited with code ${tab.exitCode}.`
    : `${tab.label} has ended.`;
}

export function CodingTerminalPanel({
  id,
  role,
  'aria-labelledby': ariaLabelledBy,
  hidden,
  presentation = 'layout',
  terminalOpen,
  tabs,
  activeTabId,
  editingTabId,
  onDragStart,
  onDragStartToOpen,
  onToggleOpen,
  onSelectTab,
  onStartRename,
  onFinishRename,
  onCancelRename,
  onCloseTab,
  closingTabIds = new Set(),
  closeErrors = {},
  onTabRestarted,
  notice,
  onToggleTabMode,
  canTogglePTY,
  onOpenNewTerminal,
  onTerminalOpened,
  projectSlug,
  projectId,
  workingDir,
  emptyStatus,
}: {
  id?: string;
  role?: React.AriaRole;
  'aria-labelledby'?: string;
  hidden?: boolean;
  presentation?: 'layout' | 'pane';
  terminalOpen: boolean;
  tabs: TerminalTab[];
  activeTabId: string;
  editingTabId: string | null;
  onDragStart?: (event: React.MouseEvent) => void;
  onDragStartToOpen?: (event: React.MouseEvent) => void;
  onToggleOpen?: () => void;
  onSelectTab: (id: string) => void;
  onStartRename: (id: string) => void;
  onFinishRename: (id: string, label: string) => void;
  onCancelRename: () => void;
  onCloseTab: (id: string) => void | Promise<void>;
  /** Terminal close is service-owned; tab state remains visible while pending. */
  closingTabIds?: ReadonlySet<string>;
  /** Per-tab close errors remain visible and can be retried. */
  closeErrors?: Readonly<Record<string, string>>;
  /** Runs a script tab's program again under the same session. */
  /** A script tab's program was run again. */
  onTabRestarted?: (id: string) => void;
  /** A failure that belongs to no tab (a script that did not start). */
  notice?: string | null;
  onToggleTabMode: (id: string) => void;
  canTogglePTY: (tab: TerminalTab) => boolean;
  onOpenNewTerminal: () => void;
  /** A tab's new terminal was accepted under this server session id. */
  onTerminalOpened?: (tabId: string, terminalId: string) => void;
  projectSlug: string;
  /** Absent while the Project is loading; terminals wait for it. */
  projectId?: string;
  workingDir: string;
  /** Shown instead of the empty state while there are no tabs to show. */
  emptyStatus?: ReactNode;
}) {
  const moveFocus = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    const items = Array.from(
      event.currentTarget
        .closest('[role="tablist"]')
        ?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [],
    );
    const nextIndex = nextTabIndex(index, items.length, event.key);
    if (nextIndex === null) return;
    event.preventDefault();
    const next = items[nextIndex]!;
    onSelectTab(next.dataset.terminalTabId!);
    next.focus();
  };

  // Inside a host that draws the pane's head itself (the Coding layout's
  // lower panel), the tab strip renders INTO that row after the host's
  // heading — one row of chrome, not two (#3046 round). One terminal draws
  // no strip at all (#3047): no tab to choose, only its own controls (its
  // run's status, its mode toggle and its close), each named for it.
  const headSlots = usePaneHeadSlots();
  const single = tabs.length === 1 ? tabs[0]! : null;
  const tabsRef = useRef<HTMLDivElement>(null);
  const renameButtonRef = useRef<HTMLButtonElement>(null);
  const singleRenameRef = useRef<HTMLInputElement>(null);
  const renameFocusReturn = useRef(false);
  // The lone terminal's edit takes focus, with its name selected, once: when
  // the edit starts. Not on every render (a sessions poll re-renders while
  // the reader types), which would select the name again and let the next
  // keystroke replace it.
  const editingSingle = tabs.length === 1 && editingTabId === tabs[0]!.id;
  useEffect(() => {
    if (!editingSingle) return;
    singleRenameRef.current?.focus();
    singleRenameRef.current?.select();
  }, [editingSingle]);
  useEffect(() => {
    if (editingTabId !== null || !renameFocusReturn.current) return;
    renameFocusReturn.current = false;
    renameButtonRef.current?.focus();
  }, [editingTabId]);
  useEffect(() => {
    tabsRef.current
      ?.querySelector(`[data-terminal-tab-id="${activeTabId}"]`)
      ?.closest('.coding-layout__terminal-tab-item')
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeTabId]);
  /** A tab's own controls beside it: its mode toggle and its close. */
  const tabControls = (tab: TerminalTab) => {
    const isClosing = closingTabIds.has(tab.id);
    return (
      <>
        {tab.type === 'agent' && canTogglePTY(tab) && (
          <button
            type="button"
            className="coding-layout__terminal-tab-toggle"
            onClick={() => onToggleTabMode(tab.id)}
            title={
              tab.mode === 'terminal'
                ? 'Switch to Chat UI'
                : 'Switch to Terminal'
            }
            aria-label={
              tab.mode === 'terminal'
                ? `Switch ${tab.label} to Chat UI`
                : `Switch ${tab.label} to Terminal`
            }
          >
            {tab.mode === 'terminal' ? <MessageGlyph /> : '>_'}
          </button>
        )}
        <button
          type="button"
          className="coding-layout__terminal-tab-close"
          aria-label={isClosing ? `Closing ${tab.label}` : `Close ${tab.label}`}
          disabled={isClosing}
          onClick={() => onCloseTab(tab.id)}
        >
          ×
        </button>
      </>
    );
  };
  const singleStatus = single?.type === 'script' ? scriptStatus(single) : null;
  /**
   * A tab's name being edited: Enter or leaving it saves, Escape cancels.
   * Opened from a lone terminal's Rename button it takes focus, and focus
   * goes back to that button when the edit ends from the keyboard.
   */
  const renameInput = (tab: TerminalTab, takeFocus = false) => (
    <input
      ref={takeFocus ? singleRenameRef : undefined}
      aria-label={`Rename ${tab.label}`}
      className="coding-layout__terminal-tab-rename"
      defaultValue={tab.label}
      onBlur={(event) => onFinishRename(tab.id, event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !isComposingKeyEvent(event)) {
          if (takeFocus) renameFocusReturn.current = true;
          onFinishRename(tab.id, event.currentTarget.value);
        }
        if (event.key === 'Escape') {
          if (takeFocus) renameFocusReturn.current = true;
          onCancelRename();
        }
      }}
    />
  );
  const bar = (
    <div
      className={`coding-layout__terminal-bar${headSlots ? ' coding-layout__terminal-bar--head' : ''}`}
    >
      {single ? (
        <div className="coding-layout__terminal-tab-item coding-layout__terminal-single">
          {/* The header names the one terminal and renames it as a tab does:
              a double-click on the name, or its Rename button. */}
          {editingTabId === single.id ? (
            renameInput(single, true)
          ) : (
            <>
              {/* biome-ignore lint/a11y/noStaticElementInteractions: the double-click is the tab's own pointer shortcut; the Rename button beside it is the control. */}
              <span
                className="coding-layout__terminal-single-name"
                onDoubleClick={() => onStartRename(single.id)}
              >
                {single.label}
              </span>
              <button
                ref={renameButtonRef}
                type="button"
                className="coding-layout__terminal-tab-toggle coding-layout__terminal-single-rename"
                title="Rename"
                aria-label={`Rename ${single.label}`}
                onClick={() => onStartRename(single.id)}
              >
                <EditGlyph />
              </button>
            </>
          )}
          {singleStatus && (
            <StatusChip
              tone={singleStatus.tone}
              workStatus={singleStatus.text}
              className="coding-layout__terminal-tab-status"
            >
              {singleStatus.text}
            </StatusChip>
          )}
          {tabControls(single)}
        </div>
      ) : (
        <div
          ref={tabsRef}
          className="coding-layout__terminal-tabs"
          role="tablist"
          aria-label="Terminal tabs"
        >
          {tabs.map((tab, index) => {
            const selected = tab.id === activeTabId;
            const status = tab.type === 'script' ? scriptStatus(tab) : null;
            const tabId = `coding-terminal-tab-${tab.id}`;
            const panelId = `coding-terminal-panel-${tab.id}`;
            return (
              <div className="coding-layout__terminal-tab-item" key={tab.id}>
                {editingTabId === tab.id ? (
                  renameInput(tab)
                ) : (
                  <button
                    id={tabId}
                    type="button"
                    role="tab"
                    aria-label={
                      status ? `${tab.label}, ${status.text}` : tab.label
                    }
                    aria-controls={panelId}
                    aria-selected={selected}
                    tabIndex={selected ? 0 : -1}
                    // Inactive tabs are icon-only (#3047): the tip says the name.
                    title={selected ? undefined : tab.label}
                    data-terminal-tab-id={tab.id}
                    className={`coding-layout__terminal-tab ${selected ? 'coding-layout__terminal-tab--active' : ''}`}
                    onClick={() => onSelectTab(tab.id)}
                    onDoubleClick={() => onStartRename(tab.id)}
                    onKeyDown={(event) => moveFocus(event, index)}
                  >
                    <span className="coding-layout__terminal-tab-icon">
                      {tab.type === 'agent' ? (
                        <AgentGlyph />
                      ) : tab.type === 'script' ? (
                        <PlayGlyph />
                      ) : (
                        '>'
                      )}
                    </span>
                    <span className="coding-layout__terminal-tab-label">
                      {tab.label}
                    </span>
                    {status && (
                      <StatusChip
                        tone={status.tone}
                        workStatus={status.text}
                        className="coding-layout__terminal-tab-status"
                      >
                        {status.text}
                      </StatusChip>
                    )}
                  </button>
                )}
                {tabControls(tab)}
              </div>
            );
          })}
        </div>
      )}
      {headSlots && tabs.length === 0 ? null : (
        // In a host's head with no terminal yet, the empty state's own
        // "New Terminal" says it; a second "+" would say it twice. Outside
        // the scrolling strip, so it stays in reach with many tabs.
        <button
          type="button"
          className="coding-layout__terminal-tab-add"
          onClick={onOpenNewTerminal}
          title="New terminal"
          aria-label="New terminal"
        >
          +
        </button>
      )}
      {presentation === 'layout' && (
        <button
          type="button"
          className="coding-layout__terminal-toggle"
          onClick={onToggleOpen}
          // The chord this used to advertise (Ctrl+J) is handled nowhere —
          // the tooltip was fiction. If the shortcut ever gets registered,
          // withShortcutHint reports it from the registry instead of a
          // hardcoded string that can lie.
          //
          // The visible `⌃J` keycap was the same fiction and outlived the
          // tooltip's removal: no shortcut registers `j` with any modifier,
          // so the chord fails on macOS too — it is not a platform bug to
          // route through `formatShortcutChord`, it is a chord that does not
          // exist. Removed rather than reformatted (#1649). Restore it by
          // registering the shortcut and reading the registry, never by
          // typing the keycap back in.
          title={`${terminalOpen ? 'Hide' : 'Show'} terminal`}
        >
          {terminalOpen ? <ArrowDownGlyph /> : <ArrowUpGlyph />}
          {terminalOpen ? 'Hide' : 'Show'}
        </button>
      )}
    </div>
  );
  return (
    <section
      id={id}
      role={role}
      aria-labelledby={ariaLabelledBy}
      hidden={hidden}
      className={`coding-layout__terminal${presentation === 'pane' ? ' coding-layout__terminal--pane' : ''}`}
    >
      {presentation === 'layout' && (
        <button
          type="button"
          className="coding-layout__drag-handle"
          aria-label="Resize terminal"
          onMouseDown={terminalOpen ? onDragStart : onDragStartToOpen}
          onDoubleClick={onToggleOpen}
        >
          <div className="coding-layout__drag-grip" />
        </button>
      )}
      {headSlots
        ? headSlots.leading
          ? createPortal(bar, headSlots.leading)
          : null
        : bar}
      {notice ? (
        <div className="coding-layout__terminal-close-error" role="alert">
          <span>{notice}</span>
        </div>
      ) : null}
      {tabs.map((tab) =>
        closeErrors[tab.id] ? (
          <div
            className="coding-layout__terminal-close-error"
            key={`close-error-${tab.id}`}
            role="alert"
          >
            <span>
              Unable to close {tab.label}: {closeErrors[tab.id]}
            </span>
            <button type="button" onClick={() => onCloseTab(tab.id)}>
              Retry close
            </button>
          </div>
        ) : null,
      )}
      <div
        className="coding-layout__terminal-body"
        style={terminalOpen ? undefined : { display: 'none' }}
      >
        {tabs.length === 0 && emptyStatus ? (
          emptyStatus
        ) : tabs.length === 0 ? (
          <div className="coding-layout__terminal-empty">
            <div className="coding-layout__terminal-empty-content">
              <span className="coding-layout__terminal-empty-icon">{'>_'}</span>
              <p>No active terminals</p>
              <button type="button" onClick={onOpenNewTerminal}>
                + New Terminal
              </button>
            </div>
          </div>
        ) : (
          tabs.map((tab) => (
            <div
              key={tab.id}
              id={`coding-terminal-panel-${tab.id}`}
              {...(single
                ? {}
                : {
                    role: 'tabpanel',
                    'aria-labelledby': `coding-terminal-tab-${tab.id}`,
                  })}
              style={{
                display: tab.id === activeTabId ? 'contents' : 'none',
              }}
            >
              {tab.type === 'agent' && tab.mode === 'chat' && tab.agentSlug ? (
                <ACPChatPanel
                  projectSlug={projectSlug}
                  agentSlug={tab.agentSlug}
                  tabId={tab.id}
                  isActive={tab.id === activeTabId}
                />
              ) : (
                <TerminalPanel
                  projectSlug={projectSlug}
                  workingDir={workingDir}
                  target={
                    projectId ? { projectId, bindingKey: 'project' } : undefined
                  }
                  viewKey={tab.id}
                  terminalId={tab.terminalId}
                  {...(tab.type === 'script' && {
                    attachOnly: true,
                    command: true,
                    ended: { message: scriptEndedText(tab) },
                    onRestarted: () => onTabRestarted?.(tab.id),
                  })}
                  legacyTerminalId={tab.legacyTerminalId}
                  launch={
                    tab.type === 'agent' && tab.connectionId
                      ? {
                          kind: 'agent',
                          connectionId: tab.connectionId,
                          mode: tab.agentMode || tab.agentSlug || '',
                        }
                      : undefined
                  }
                  onOpened={(terminalId) =>
                    onTerminalOpened?.(tab.id, terminalId)
                  }
                  isActive={tab.id === activeTabId}
                />
              )}
            </div>
          ))
        )}
      </div>
    </section>
  );
}
