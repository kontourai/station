import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * Phone Active work closes back to Chat actions.
 *
 * The phone opens Active work from the Chat actions sheet, which closes on the
 * tap, so the button that is still on screen is the header's Chat actions
 * trigger. The real header, its real sheet and the real Active work frame run in
 * Chromium at 390; the dock around them is not mounted. The frame is given the
 * same return target the dock gives it (`mobileChatActionsTrigger`).
 */
const fixture = `
  import React, {useRef, useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {ChatDockMobileHeader} from './src-ui/src/components/chat-dock/ChatDockMobileHeader';
  import {ActiveWorkContextFrame} from './src-ui/src/components/chat-dock/ActiveWorkContextFrame';
  import {mobileChatActionsTrigger} from './src-ui/src/components/chat-dock/mobileChatActionsTrigger';

  const session = {
    id: 'task-1', agentSlug: 'codex', agentName: 'Codex', title: 'Active work', source: 'manual',
    messages: [], input: '', attachments: [], queuedMessages: [], status: 'idle', createdAt: 1, updatedAt: 2,
    inputHistory: [], projectSlug: 'demo', projectName: 'Demo project',
  };
  const gitStatus = { isRepo: true, branch: 'main', changes: [' M a.ts'], staged: 0, unstaged: 1, untracked: 0, lastCommit: null, ahead: 0, behind: 0 };

  function App() {
    const [panel, setPanel] = useState(null);
    const inboxTriggerRef = useRef(null);
    const noop = () => {};
    return (
      <div style={{minHeight: '100dvh'}}>
        <ChatDockMobileHeader
          hasConversation
          showDrawerToggle={false}
          showConnection={false}
          sessionTitle="Release notes"
          agentIdentity={null}
          activeCount={0}
          unreadCount={0}
          inboxTriggerRef={inboxTriggerRef}
          onToggleInbox={noop}
          onToggleSidebar={noop}
          onDragPointerDown={noop}
          onDragClickCapture={noop}
          dockToggle={null}
          onNewChat={noop}
          overflow={{
            onOpenConversation: noop,
            onOpenChatSettings: noop,
            onOpenProject: null,
            openProjectName: null,
            onOpenProfile: noop,
            onOpenAppSettings: noop,
            onCollapseDock: noop,
            onExpandDock: noop,
            onRestoreDock: noop,
            isDockMaximized: false,
            panelActions: [{ key: 'files', label: 'Changed files', onSelect: () => setPanel('files') }],
          }}
        />
        {panel && (
          <ActiveWorkContextFrame
            panel="files" isMobile session={session} gitStatus={gitStatus} link={{projectSlug: null, projectId: null, dockProjectSlug: null, openPathInMain: noop}} readsSessionDirectory={false}
            returnFocusTarget={mobileChatActionsTrigger(null)}
            onClose={() => setPanel(null)} onOpenProjectContext={noop}
          />
        )}
      </div>
    );
  }
  createRoot(document.getElementById('root')).render(<App />);
`;

test('phone Active work, opened from Chat actions, closes back to Chat actions in both themes', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture, [], {
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
  });
  page.setDefaultTimeout(8000);
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await page.setViewportSize({ width: 390, height: 844 });
    const settle = () =>
      page.evaluate(
        () =>
          new Promise((done) =>
            setTimeout(
              () => requestAnimationFrame(() => requestAnimationFrame(done)),
              300,
            ),
          ),
      );
    for (const theme of ['light', 'dark']) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      for (const closeBy of ['Escape', 'close button']) {
        const trigger = page.getByRole('button', { name: 'Chat actions' });
        await trigger.tap();
        await page
          .getByRole('menuitemcheckbox', { name: 'Changed files' })
          .tap();
        const sheet = page.getByRole('dialog', { name: 'Active work files' });
        await sheet.waitFor();
        if (closeBy === 'Escape') await page.keyboard.press('Escape');
        else
          await sheet
            .getByRole('button', { name: /^Close/ })
            .first()
            .tap();
        await sheet.waitFor({ state: 'detached' });
        await settle();
        expect(
          await page.evaluate(() => {
            const el = document.activeElement;
            return `${el?.tagName}:${el?.getAttribute('aria-label')}`;
          }),
          `${theme}, closed by ${closeBy}`,
        ).toBe('BUTTON:Chat actions');
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 120_000);
