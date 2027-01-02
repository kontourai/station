import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  fixtureRequestScope,
  scrollBrowserFixture,
} from './scroll-browser-fixture';

/**
 * The Coding page's header family, measured in Chromium against the real
 * cascade: every pane has one head row, and the rows are one row.
 *
 * Real: `CodingWorkbench` (its bar, its side and lower panel heads, its phone
 * picker and Tools sheet, its rail), the two bars that head Chat on a phone
 * and the one that heads it on a computer (`ChatWorkspaceHeader`,
 * `ChatDockMobileHeader`), the Terminal's tab strip (`CodingTerminalPanel`),
 * the shared `IconButton` and `ActionOverflowMenu`, the navigation store, and
 * every stylesheet.
 *
 * A stand-in: `ChatDock` (it hands the real bars what it knows about its
 * pane), the terminal's emulator, and the Files, Diff, File preview and
 * Browser panes' bodies. Each stand-in puts into the head's slots what the
 * pane itself puts there, through the same `usePaneHeadSlots` contract, so a
 * change inside one of those panes' own head code is not seen here; each
 * pane's own test pins that.
 */
const CHAT_TITLE = 'Fix the flaky login test before the release branch is cut';

const occupants: Plugin = {
  name: 'coding-header-occupants',
  setup(builder) {
    const modules: Record<string, string> = {
      ChatDock: `
        import React, { createRef } from 'react';
        import { ChatWorkspaceHeader } from './src-ui/src/components/chat-dock/ChatWorkspaceHeader';
        import { ChatDockMobileHeader } from './src-ui/src/components/chat-dock/ChatDockMobileHeader';
        import { useIsMobile } from './src-ui/src/hooks/useIsMobile';
        const noop = () => {};
        const inboxTrigger = createRef();
        const paletteAnchor = createRef();
        const detailsTrigger = createRef();
        const chrome = {
          canMaximize: true, isDockMaximized: true, isDockOpen: true,
          availableDockSlotPlacements: ['bottom'], effectiveDockSlotPlacement: 'bottom',
          toggleDockMaximize: noop, setRegionOpen: noop,
          onHeaderDragPointerDown: noop, onHeaderDragClickCapture: noop,
        };
        export function ChatWorkspacePane() {
          const phone = useIsMobile();
          const [showing, setShowing] = React.useState('chat');
          window.setChat = setShowing;
          const title = showing === 'start' ? 'New chat' : ${JSON.stringify(CHAT_TITLE)};
          return (
            <section id="chat-workspace-pane" className="chat-dock chat-workspace-pane chat-workspace-pane--fullscreen">
              {phone && showing === 'inbox' ? (
                <ChatDockMobileHeader showDrawerToggle={false} showConnection={false}
                  hasConversation inboxActive sessionTitle="Chats" agentIdentity={null}
                  activeCount={0} activeChatWorking={false} unreadCount={0}
                  inboxToolsHostRef={noop} inboxTriggerRef={inboxTrigger}
                  onToggleInbox={noop} onToggleSidebar={noop}
                  onDragPointerDown={noop} onDragClickCapture={noop}
                  dockToggle={{ state: 'open', onExpand: noop, onCollapse: noop }}
                  onNewChat={noop}
                  overflow={{ onOpenConversation: noop, onOpenChatSettings: noop, onOpenProject: null,
                    openProjectName: null, onOpenProfile: noop, onOpenAppSettings: noop,
                    regionPanes: [], onSelectRegionPane: noop, onCollapseDock: noop,
                    onExpandDock: noop, onRestoreDock: noop, isDockMaximized: true }} />
              ) : (
                <ChatWorkspaceHeader chrome={chrome} title={title}
                  meta={showing === 'chat' ? 'Codex · GPT' : undefined}
                  isMobile={phone} fullscreen paletteAnchor={paletteAnchor}
                  inbox={{ column: !phone, open: false, needsYou: 0, working: 0, unread: 0,
                    trigger: inboxTrigger, onToggle: noop }}
                  details={showing === 'chat' ? { open: false, trigger: detailsTrigger, onOpen: noop } : undefined}
                  showing={showing === 'start' ? 'start' : 'chat'} onNewChat={noop}
                  actions={[{ key: 'rename', label: 'Rename', onSelect: noop }]} />
              )}
              <div className="chat-messages" style={{ flex: 1, padding: 16 }}>
                <textarea aria-label="Message" />
              </div>
            </section>
          );
        }`,
      TerminalPanel:
        'import React from "react"; export const TerminalPanel = () => <div className="coding-terminal-shell" />;',
      ACPChatPanel:
        'import React from "react"; export const ACPChatPanel = () => null;',
    };
    builder.onResolve({ filter: /./ }, (args) => {
      const key = args.path.split('/').at(-1)!;
      return key in modules ? { path: key, namespace: 'occupants' } : undefined;
    });
    builder.onLoad({ filter: /.*/, namespace: 'occupants' }, (args) => ({
      contents: modules[args.path],
      loader: 'tsx',
      resolveDir: process.cwd(),
    }));
  },
};

const fixture = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import '@/components/chat/chat.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NavigationProvider } from '@/contexts/NavigationContext';
import { KeyboardShortcutsProvider } from '@/contexts/KeyboardShortcutsContext';
import { DialogHistoryHostBoundary } from '@/components/DialogHistoryHost';
import { navigationStore } from '@/contexts/navigation-store';
import { CodingWorkbench } from '@/components/coding-layout/CodingWorkbench';
import { CodingTerminalPanel } from '@/components/coding-layout/CodingTerminalPanel';
import { useCodingWide } from '@/components/coding-layout/codingPanels';
import { useCodingStackSelection, resolveCodingStackLocation } from '@/components/coding-layout/codingStackPage';
import { ActionOverflowMenu } from '@/components/ActionOverflowMenu';
import { IconButton } from '@/components/IconButton';
import { CopyGlyph, PlusGlyph } from '@/components/icons/Glyph';
import { WrapGlyph } from '@/components/coding-layout/diffGlyphs';
import '@/components/coding-layout/DiffPanel.css';
import '@/components/coding-layout/CodingLayout.css';
import '@/components/Segmented.css';
import '@/workspace-panes/FilePreviewPane.css';
import { usePaneHeadSlots } from '@/workspace-panes/PaneHeadSlots';
import { ChatWorkspacePreviewContext, DEFAULT_CHAT_WORKSPACE_PREVIEW } from '@/app-shell/chat-workspace-preview';
import { WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR_ID } from '@kontourai/station-contracts/workspace-file-preview';
import { WORKSPACE_BROWSER_PREVIEW_PANE_DESCRIPTOR_ID } from '@kontourai/station-contracts/workspace-browser-preview';
import {
  createWorkspaceCodingDiffPaneInstance,
  createWorkspaceCodingFileBrowserPaneInstance,
  createWorkspaceCodingTerminalPaneInstance,
} from '@kontourai/station-contracts/workspace-coding-panels';

const noop = () => {};
const diff = createWorkspaceCodingDiffPaneInstance('demo');
const files = createWorkspaceCodingFileBrowserPaneInstance('demo');
const terminal = createWorkspaceCodingTerminalPaneInstance('demo');
// Occurrences of the two panes a reader opens: only their identity is read.
const preview = { ...files, descriptorId: WORKSPACE_FILE_PREVIEW_PANE_DESCRIPTOR_ID, instanceId: 'preview-1', stateKey: 'preview-1' };
const browser = { ...files, descriptorId: WORKSPACE_BROWSER_PREVIEW_PANE_DESCRIPTOR_ID, instanceId: 'browser-1', stateKey: 'browser-1' };
const instances = [diff, files, terminal, preview, browser];
const labels = new Map([[diff, 'Diff'], [files, 'Files'], [terminal, 'Terminal'], [preview, 'CodingWorkbenchSeparators.chrome.geometry.test.tsx'], [browser, 'Browser']]);
const scope = { kind: 'project', projectId: 'demo', layoutId: 'coding' };
const tabs = [
  { id: 'term-a', type: 'shell', label: 'Shell 1', terminalId: 'a' },
  { id: 'term-b', type: 'shell', label: 'Shell 2', terminalId: 'b' },
];
navigationStore.navigate('/projects/demo/layouts/coding');

function Terminal() {
  return <CodingTerminalPanel presentation="pane" terminalOpen tabs={tabs} activeTabId="term-a"
    editingTabId={null} onSelectTab={noop} onStartRename={noop} onFinishRename={noop}
    onCancelRename={noop} onCloseTab={noop} onToggleTabMode={noop} canTogglePTY={() => false}
    onOpenNewTerminal={noop} projectSlug="demo" projectId="demo" workingDir="/repo" />;
}

/** What each pane puts into its head, as the pane does: through the slots. */
function Occupant({ paneId, loaded }) {
  const slots = usePaneHeadSlots();
  const ownsMenu = loaded && (paneId === preview.instanceId || (paneId === diff.instanceId && slots?.compact));
  const take = slots?.takeHostActions;
  React.useEffect(() => {
    if (!ownsMenu || !take) return;
    take(true);
    return () => take(false);
  }, [ownsMenu, take]);
  if (paneId === terminal.instanceId) return <Terminal />;
  const body = <div data-testid="pane-body" style={{ flex: 1, padding: 16 }}>Pane body</div>;
  if (!slots || !loaded) return body;
  const into = (slot, node) => (slot ? createPortal(node, slot) : null);
  const menu = (label, rows, trigger = 'icon-button') => (
    <ActionOverflowMenu label={label} triggerClassName={trigger}
      presentation={slots.compact ? 'sheet' : 'menu'} sheetTitle={label}
      actions={[...rows, ...(slots.hostActions ?? [])]} />
  );
  if (paneId === files.instanceId)
    return <>{into(slots.trailing, <IconButton aria-label="New file or folder"><PlusGlyph /></IconButton>)}{body}</>;
  if (paneId === diff.instanceId)
    return <>
      {into(slots.leading, <span className="diff-stat"><span>12 files</span><span>+340</span><span>−18</span></span>)}
      {into(slots.trailing, slots.compact
        ? menu('More actions for Diff', [{ key: 'wrap', label: 'Wrap lines', onSelect: noop }])
        : <div className="diff-panel__tools diff-panel__tools--head">
            {['Collapse all files', 'Expand all files', 'Split view', 'Wrap lines'].map((name) => (
              <button key={name} type="button" className="diff-tool" aria-label={name} title={name}><WrapGlyph /></button>
            ))}
          </div>)}
      {body}
    </>;
  if (paneId === preview.instanceId)
    return <>
      {into(slots.leading, <fieldset className="segmented workspace-file-preview__segmented"><button type="button" className="segmented__option" aria-pressed="true">File</button><button type="button" className="segmented__option" aria-pressed="false">Changes</button></fieldset>)}
      {into(slots.trailing, <>
        {slots.compact ? null : <IconButton className="workspace-file-preview__icon" aria-label="Copy path"><CopyGlyph /></IconButton>}
        {menu('More file actions', [{ key: 'wrap', label: 'Wrap lines', onSelect: noop }], 'icon-button workspace-file-preview__icon')}
      </>)}
      {body}
    </>;
  return body;
}

function App() {
  const selection = useCodingStackSelection();
  const wide = useCodingWide();
  const [loaded, setLoaded] = React.useState(true);
  window.setLoaded = setLoaded;
  const location = resolveCodingStackLocation(scope, instances, selection.pane, selection.paneScope);
  return (
    <div style={{ height: '100dvh', display: 'flex', flexDirection: 'column' }}>
      <CodingWorkbench projectId="demo" projectSlug="demo" stackName="Coding"
        drillInOrder={[diff.descriptorId, files.descriptorId, terminal.descriptorId]}
        centerChat wide={wide} location={location} scope={scope} instances={instances}
        hostDocument={() => null} paneLabel={(instance) => labels.get(instance) ?? 'Pane'}
        paneDetail={(instance) => (instance === preview ? 'src-ui/src/components/coding-layout/__tests__/CodingWorkbenchSeparators.chrome.geometry.test.tsx' : null)}
        hostOpen={{ open: () => ({ ok: true }), close: noop }} onOpenCatalog={noop}
        closable={(instance) => instance === preview || instance === browser}
        badges={{ [diff.descriptorId]: 12 }}
        terminal={{ instance: terminal, render: () => <Terminal /> }}>
        <Occupant paneId={location.paneId} loaded={loaded} />
      </CodingWorkbench>
    </div>
  );
}

createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <KeyboardShortcutsProvider><NavigationProvider><DialogHistoryHostBoundary>
      <ChatWorkspacePreviewContext.Provider value={{ ...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled: true }}>
        <App />
      </ChatWorkspacePreviewContext.Provider>
    </DialogHistoryHostBoundary></NavigationProvider></KeyboardShortcutsProvider>
  </QueryClientProvider>);
`;

/** Where to write the renders, for a reviewer who asks for them. */
const captureDir = process.env.STATION_CODING_HEADER_CAPTURE_DIR;

async function capturePng(page: Page, name: string) {
  if (!captureDir) return;
  mkdirSync(captureDir, { recursive: true });
  await page.screenshot({ path: resolve(captureDir, `${name}.png`) });
}
const THEMES = ['dark', 'light'] as const;
const TOOLS = [
  'Diff',
  'Files',
  'Terminal',
  'CodingWorkbenchSeparators.chrome.geometry.test.tsx',
  'Browser',
] as const;

async function mount(width: 390 | 1440) {
  const phone = width === 390;
  const mounted = await scrollBrowserFixture(
    fixture,
    [occupants, fixtureRequestScope],
    phone
      ? { viewport: { width, height: 844 }, hasTouch: true, isMobile: true }
      : { viewport: { width, height: 900 } },
  );
  await mounted.page.addStyleTag({
    content:
      resolveCssImports(resolve(import.meta.dirname, '../index.css')) +
      resolveCssImports(
        resolve(import.meta.dirname, '../components/control-surfaces.css'),
      ),
  });
  // The app's cascade order: the entry sheets first, component sheets after.
  await mounted.page.evaluate(() =>
    document.head.append(document.head.querySelector('style')!),
  );
  await mounted.page.locator('.coding-workbench').waitFor();
  await mounted.page.evaluate(() => document.fonts.ready);
  return mounted;
}

async function settle(page: Page) {
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
  await page.evaluate(() =>
    Promise.allSettled(
      document.getAnimations().map((animation) => animation.finished),
    ),
  );
}

async function setTheme(page: Page, theme: (typeof THEMES)[number]) {
  await page.evaluate((value) => {
    document.documentElement.setAttribute('data-theme', value);
    document.body.dataset.theme = value;
  }, theme);
  await settle(page);
}

/** Every head row on screen: its box, its title, its controls. */
function readHeads(page: Page) {
  return page.evaluate(() => {
    const shown = (element: Element) => {
      if (element.closest('[inert], [hidden], [aria-hidden="true"]'))
        return false;
      const style = getComputedStyle(element);
      if (style.visibility === 'hidden' || style.display === 'none')
        return false;
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0;
    };
    const box = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      };
    };
    // What a finger can hit: the control, or the larger centred area its
    // ::before or ::after draws over it (the segmented control's options).
    const target = (element: Element) => {
      const rect = element.getBoundingClientRect();
      let width = rect.width;
      let height = rect.height;
      for (const pseudo of ['::before', '::after']) {
        const style = getComputedStyle(element, pseudo);
        if (style.content === 'none' || style.position !== 'absolute') continue;
        width = Math.max(width, Number.parseFloat(style.width) || 0);
        height = Math.max(height, Number.parseFloat(style.height) || 0);
      }
      return { width, height };
    };
    const rows = [
      ...document.querySelectorAll(
        '.coding-workbench__head, .chat-workspace-header, .chat-dock__mobile-header',
      ),
    ].filter(shown);
    return {
      viewport: window.innerWidth,
      pageOverflow:
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
      rows: rows.map((row) => {
        const title = [
          ...row.querySelectorAll(
            '.coding-workbench__panel-title, .chat-workspace-header__title > span, .chat-dock__active-identity-title, .chat-dock__mobile-identity',
          ),
        ].find(shown);
        const titleStyle = title && getComputedStyle(title);
        return {
          kind: row.className,
          box: box(row),
          title: title
            ? {
                text: title.textContent,
                size: titleStyle!.fontSize,
                weight: titleStyle!.fontWeight,
                family: titleStyle!.fontFamily,
                box: box(title),
              }
            : null,
          controls: [...row.querySelectorAll('button')]
            .filter(shown)
            .map((button) => {
              const glyph = button.querySelector('svg:not(.choice-caret)');
              const point = box(button);
              const hit = document.elementFromPoint(
                (point.left + point.right) / 2,
                (point.top + point.bottom) / 2,
              );
              return {
                name:
                  button.getAttribute('aria-label') ?? button.textContent ?? '',
                tab: button.getAttribute('role') === 'tab',
                iconButton: button.classList.contains('icon-button'),
                picker: button.classList.contains(
                  'coding-workbench__tool-trigger',
                ),
                inStrip: Boolean(
                  button.closest(
                    '.coding-layout__terminal-tabs, .segmented, .coding-workbench__crumbs',
                  ),
                ),
                box: point,
                target: target(button),
                glyph: glyph ? box(glyph) : null,
                reachable: Boolean(
                  hit && (hit === button || button.contains(hit)),
                ),
              };
            }),
        };
      }),
    };
  });
}

type Heads = Awaited<ReturnType<typeof readHeads>>;
type Row = Heads['rows'][number];

/** Nothing in a head is cut off by its row or the screen. */
function expectUnclipped(heads: Heads, where: string) {
  expect(heads.pageOverflow, `${where}: the page scrolls sideways`).toBe(0);
  for (const row of heads.rows) {
    expect(
      row.box.right,
      `${where}: a head leaves the screen`,
    ).toBeLessThanOrEqual(heads.viewport + 0.5);
    for (const control of row.controls) {
      // A strip (terminal tabs, a view toggle) scrolls inside its slot.
      if (control.inStrip) continue;
      const label = `${where}: ${control.name}`;
      expect(control.box.left, label).toBeGreaterThanOrEqual(
        row.box.left - 0.5,
      );
      expect(control.box.right, label).toBeLessThanOrEqual(row.box.right + 0.5);
      expect(control.box.top, label).toBeGreaterThanOrEqual(row.box.top - 0.5);
      expect(control.box.bottom, label).toBeLessThanOrEqual(
        row.box.bottom + 0.5,
      );
      expect(control.reachable, `${label} is covered`).toBe(true);
    }
    // Controls outside a strip never overlap each other.
    const boxes = row.controls.filter((control) => !control.inStrip);
    for (let i = 0; i < boxes.length; i += 1)
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i]!.box;
        const b = boxes[j]!.box;
        expect(
          a.left < b.right - 0.5 && b.left < a.right - 0.5,
          `${where}: ${boxes[i]!.name} overlaps ${boxes[j]!.name}`,
        ).toBe(false);
      }
  }
}

const head = (heads: Heads, kind: string): Row => {
  const row = heads.rows.find((candidate) => candidate.kind.includes(kind));
  if (!row) throw new Error(`No ${kind} head among ${heads.rows.length}`);
  return row;
};

async function pickTool(page: Page, name: string) {
  await page
    .getByRole('button', { name: /^Switch tool, current:/ })
    .filter({ visible: true })
    .click();
  await page
    .getByRole('dialog', { name: 'Tools' })
    .getByRole('button', { name: new RegExp(`^${name}(,|$)`) })
    .click();
  await page
    .getByRole('button', { name: `Switch tool, current: ${name}` })
    .waitFor();
  await settle(page);
}

test('on a phone every pane has one head row: one height, one title type, one glyph and action size, and the picker in one box', async () => {
  const { browser, page, errors } = await mount(390);
  try {
    for (const theme of THEMES) {
      await setTheme(page, theme);
      const seen: {
        name: string;
        row: Row;
      }[] = [];
      const capture = async (name: string, kind: string) => {
        await settle(page);
        const heads = await readHeads(page);
        // One head row per pane: never the bar above the pane's own.
        expect(heads.rows, `${name}: head rows`).toHaveLength(1);
        expectUnclipped(heads, `${name} ${theme}`);
        seen.push({ name, row: head(heads, kind) });
        await capturePng(page, `${name}-390-${theme}`);
      };

      // Chat: its list, an open chat and a new chat.
      await page.evaluate(() => window.setChat('inbox'));
      await capture('chats-list', 'chat-dock__mobile-header');
      await page.evaluate(() => window.setChat('chat'));
      await capture('chat', 'chat-workspace-header');
      await page.evaluate(() => window.setChat('start'));
      await capture('new-chat', 'chat-workspace-header');
      await page.evaluate(() => window.setChat('chat'));
      for (const tool of TOOLS) {
        await pickTool(page, tool);
        await capture(
          tool === TOOLS[3] ? 'file-preview' : tool.toLowerCase(),
          'coding-workbench__head',
        );
        // The pane's head content still loading: the row does not move.
        const loaded = await readHeads(page);
        await page.evaluate(() => window.setLoaded(false));
        await settle(page);
        const loading = await readHeads(page);
        await page.evaluate(() => window.setLoaded(true));
        expect(loading.rows).toHaveLength(1);
        expect(loading.rows[0]!.box, `${tool}: the row while loading`).toEqual(
          loaded.rows[0]!.box,
        );
        expect(loading.rows[0]!.title?.box.left).toBe(
          loaded.rows[0]!.title?.box.left,
        );
        await page
          .getByRole('button', { name: /^Back to / })
          .filter({ visible: true })
          .click();
        await settle(page);
        // A preview's way back is Files; from there, Chat.
        if (tool === TOOLS[3])
          await page.getByRole('button', { name: 'Back to Chat' }).click();
        await page
          .getByRole('button', { name: 'Switch tool, current: Chat' })
          .waitFor();
      }

      // A pane's own strip is in its head, not in a row under it: the
      // Terminal's two tabs and its New terminal.
      const terminalRow = seen.find(({ name }) => name === 'terminal')!.row;
      expect(
        terminalRow.controls
          .filter((control) => control.tab)
          .map((control) => control.name),
      ).toEqual(['Shell 1', 'Shell 2']);
      expect(
        terminalRow.controls.some((control) => control.name === 'New terminal'),
      ).toBe(true);
      // One height.
      expect(
        new Set(seen.map(({ row }) => row.box.height)),
        JSON.stringify(seen.map(({ name, row }) => [name, row.box.height])),
      ).toEqual(new Set([45]));
      // The picker: one box on every pane, the row's leading control.
      const pickers = seen.map(({ name, row }) => {
        const picker = row.controls.find((control) => control.picker);
        if (!picker) throw new Error(`${name} has no tool picker`);
        expect(row.controls[0], `${name}: the picker leads`).toBe(picker);
        return {
          left: picker.box.left,
          top: picker.box.top - row.box.top,
          width: picker.box.width,
          height: picker.box.height,
        };
      });
      expect(new Set(pickers.map((box) => JSON.stringify(box)))).toEqual(
        new Set([JSON.stringify({ left: 8, top: 0, width: 52, height: 44 })]),
      );
      // One way back, in one place, on every pane that has one.
      const backs = seen
        .map(({ row }) =>
          row.controls.find((control) => /^Back to /.test(control.name)),
        )
        .filter((control) => control !== undefined);
      expect(backs).toHaveLength(seen.length - 1);
      expect(new Set(backs.map((back) => back.box.left))).toEqual(
        new Set([64]),
      );
      // One title type on the panes this workbench names, and it is the
      // open chat's.
      const titled = seen.filter(({ name }) => name !== 'chats-list');
      expect(
        new Set(
          titled.map(({ row }) => `${row.title?.size}/${row.title?.weight}`),
        ),
        JSON.stringify(titled.map(({ name, row }) => [name, row.title])),
      ).toHaveProperty('size', 1);
      // Every control is a 44px target; every glyph one size.
      const glyphs = new Set<string>();
      for (const { name, row } of seen)
        for (const control of row.controls) {
          const label = `${name}: ${control.name}`;
          expect(control.target.height, label).toBeGreaterThanOrEqual(44);
          expect(control.target.width, label).toBeGreaterThanOrEqual(44);
          if (control.glyph && !control.inStrip)
            glyphs.add(
              `${Math.round(control.glyph.width)}x${Math.round(control.glyph.height)}`,
            );
        }
      expect(glyphs).toEqual(new Set(['14x14']));
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 120_000);

test('on a computer the Chat header and the panel heads are one row: one height, one title type, 28px actions with 16px glyphs, and the close in the corner on every pane', async () => {
  const { browser, page, errors } = await mount(1440);
  try {
    const views = page.getByRole('navigation', { name: 'Views' });
    for (const theme of THEMES) {
      await setTheme(page, theme);
      // Nothing above the Chat header: the bar gives its row back, so Chat's
      // own header is the one head row and starts at the top.
      const alone = await readHeads(page);
      expect(alone.rows).toHaveLength(1);
      const chat = head(alone, 'chat-workspace-header');
      expect(chat.box.top).toBe(0);

      const sides: { name: string; row: Row }[] = [];
      await views.getByRole('button', { name: 'Terminal' }).click();
      for (const tool of TOOLS.filter((name) => name !== 'Terminal')) {
        await views
          .getByRole('button', { name: new RegExp(`^${tool}(,|$)`) })
          .click();
        await settle(page);
        const heads = await readHeads(page);
        expectUnclipped(heads, `${tool} ${theme}`);
        const side = heads.rows.filter((row) =>
          row.kind.includes('coding-workbench__panel-head'),
        );
        // The side panel's head and the Terminal's below it.
        expect(side).toHaveLength(2);
        sides.push({ name: tool, row: side[0]! });
        if (tool === 'Diff') sides.push({ name: 'Terminal', row: side[1]! });
        // The head beside Chat starts on Chat's own line and is as tall.
        const chatNow = head(heads, 'chat-workspace-header');
        expect(side[0]!.box.top).toBe(chatNow.box.top);
        expect(side[0]!.box.height).toBe(chatNow.box.height);
        expect(side[1]!.box.height).toBe(chatNow.box.height);
        // The pane's head content still loading: the title and the close
        // stay where they are.
        await page.evaluate(() => window.setLoaded(false));
        await settle(page);
        const loading = (await readHeads(page)).rows.find((row) =>
          row.kind.includes('coding-workbench__panel-head'),
        )!;
        await page.evaluate(() => window.setLoaded(true));
        expect(loading.box).toEqual(side[0]!.box);
        expect(loading.title?.box.left).toBe(side[0]!.title?.box.left);
        expect(loading.controls.at(-1)?.box).toEqual(
          side[0]!.controls.at(-1)?.box,
        );
        await capturePng(
          page,
          `${tool === TOOLS[3] ? 'file-preview' : tool.toLowerCase()}-1440-${theme}`,
        );
      }

      // One title type, the Chat header's own.
      expect(
        new Set(
          [chat, ...sides.map(({ row }) => row)].map(
            (row) => `${row.title?.size}/${row.title?.weight}`,
          ),
        ),
      ).toEqual(new Set(['14px/600']));
      const glyphs = new Set<string>();
      const actions = new Set<string>();
      for (const { name, row } of sides) {
        // The close is the trailing corner's, the same distance in on every
        // pane, whether or not the pane puts anything in the head.
        const close = row.controls.at(-1)!;
        expect(close.name, name).toMatch(/^Close /);
        expect(row.box.right - close.box.right, name).toBe(8);
        // The name starts at the same place unless a way back leads it.
        if (!/^Back to /.test(row.controls[0]!.name))
          expect(row.title!.box.left - row.box.left, name).toBe(8);
        for (const control of row.controls) {
          if (control.inStrip || control.tab) continue;
          actions.add(`${control.box.width}x${control.box.height}`);
          if (control.glyph)
            glyphs.add(
              `${Math.round(control.glyph.width)}x${Math.round(control.glyph.height)}`,
            );
        }
      }
      expect(actions).toEqual(new Set(['28x28']));
      expect(glyphs).toEqual(new Set(['16x16']));
      // Chat's own controls are the same 28px.
      for (const control of chat.controls)
        expect(control.box.height, control.name).toBe(28);
      await views.getByRole('button', { name: 'Terminal' }).click();
      await page
        .getByRole('button', { name: /^Close / })
        .first()
        .click();
      await settle(page);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 120_000);

test('the phone picker names the pane on screen, switches panes from its sheet and works from the keyboard', async () => {
  const { browser, page, errors } = await mount(390);
  try {
    const picker = page
      .getByRole('button', { name: /^Switch tool, current:/ })
      .filter({ visible: true });
    const sheet = page.getByRole('dialog', { name: 'Tools' });
    // It names the pane on screen, and its sheet marks that pane.
    expect(await picker.getAttribute('aria-label')).toBe(
      'Switch tool, current: Chat',
    );
    await picker.click();
    const rows = sheet.getByRole('navigation', { name: 'Views' });
    expect(
      await rows
        .getByRole('button')
        .evaluateAll((buttons) =>
          buttons.map((button) => [
            button.getAttribute('aria-label') ?? button.textContent,
            button.getAttribute('aria-current'),
          ]),
        ),
    ).toEqual([
      ['Chat', 'page'],
      ['Diff, 12 changed files', null],
      ['Files', null],
      ['Terminal', null],
      ['CodingWorkbenchSeparators.chrome.geometry.test.tsx', null],
      ['Browser', null],
      ['Add tool', null],
    ]);
    // Each row is a 44px target, one above the other, in the sheet's type.
    // Measured once the sheet's open motion ends: mid-motion its transform
    // scales every row a hair under its laid-out height.
    await settle(page);
    const geometry = await rows.getByRole('button').evaluateAll((buttons) =>
      buttons.map((button) => {
        const rect = button.getBoundingClientRect();
        return {
          left: rect.left,
          height: rect.height,
          size: getComputedStyle(button).fontSize,
          clipped: button.scrollWidth > button.clientWidth + 1,
        };
      }),
    );
    expect(new Set(geometry.map((row) => row.left)).size).toBe(1);
    for (const row of geometry) {
      expect(row.height).toBeGreaterThanOrEqual(44);
      expect(row.size).toBe('18px');
      expect(row.clipped).toBe(false);
    }
    await capturePng(page, 'tools-sheet-390');
    // A row switches the pane; the picker and the title then name it.
    await rows.getByRole('button', { name: 'Files', exact: true }).click();
    await sheet.waitFor({ state: 'hidden' });
    expect(await picker.getAttribute('aria-label')).toBe(
      'Switch tool, current: Files',
    );
    expect(await page.getByRole('heading', { name: 'Files' }).isVisible()).toBe(
      true,
    );
    await picker.click();
    expect(
      await rows
        .getByRole('button', { name: 'Files', exact: true })
        .getAttribute('aria-current'),
    ).toBe('page');
    // Escape closes the sheet, changes nothing, and returns to the picker.
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'hidden' });
    await expect
      .poll(() =>
        picker.evaluate((element) => element === document.activeElement),
      )
      .toBe(true);
    expect(await picker.getAttribute('aria-label')).toBe(
      'Switch tool, current: Files',
    );
    // Focus returned by the keyboard is drawn: the shared trigger's ring.
    expect(
      await picker.evaluate((element) => {
        const style = getComputedStyle(element);
        return (
          element.matches(':focus-visible') &&
          (style.boxShadow !== 'none' ||
            (style.outlineStyle !== 'none' &&
              Number.parseFloat(style.outlineWidth) > 0))
        );
      }),
    ).toBe(true);
    // From the keyboard: Enter opens it, Tab walks the rows, Enter picks.
    await page.keyboard.press('Enter');
    await sheet.waitFor();
    for (let presses = 0; presses < 12; presses += 1) {
      const onTerminal = await page.evaluate(
        () => document.activeElement?.textContent === 'Terminal',
      );
      if (onTerminal) break;
      await page.keyboard.press('Tab');
    }
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe(
      'Terminal',
    );
    await page.keyboard.press('Enter');
    await sheet.waitFor({ state: 'hidden' });
    expect(await picker.getAttribute('aria-label')).toBe(
      'Switch tool, current: Terminal',
    );
    // One tap back to the conversation, which kept its draft's place.
    await page.getByRole('button', { name: 'Back to Chat' }).click();
    expect(await picker.getAttribute('aria-label')).toBe(
      'Switch tool, current: Chat',
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

declare global {
  interface Window {
    /** The fixture's Chat: its list, an open chat, or a new chat. */
    setChat(showing: 'inbox' | 'chat' | 'start'): void;
    /** Whether the fixture's panes have put their controls in the head. */
    setLoaded(loaded: boolean): void;
  }
}
