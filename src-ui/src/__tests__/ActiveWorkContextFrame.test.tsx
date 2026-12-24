/**
 * @vitest-environment jsdom
 */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { GitStatusResult } from '@kontourai/station-sdk';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { MarkdownLinkContextValue } from '../components/chat/MarkdownLinkContext';
import { ActiveWorkBackground } from '../components/chat-dock/ActiveWorkBackground';
import { ActiveWorkContextFrame } from '../components/chat-dock/ActiveWorkContextFrame';
import type { ChatSession } from '../types';

// The dock's own model, when a test says the dock holds the chat; the opener
// itself is recorded and otherwise runs as it does in the app.
const opener = vi.hoisted(() => ({
  holds: null as boolean | null,
  opened: [] as Array<{ path: string; thread?: string }>,
}));
vi.mock('../components/chat/openConversationPath', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../components/chat/openConversationPath')
    >();
  return {
    ...actual,
    dockHoldsConversation: (
      ...args: Parameters<typeof actual.dockHoldsConversation>
    ) => opener.holds ?? actual.dockHoldsConversation(...args),
    openConversationPath: (
      args: Parameters<typeof actual.openConversationPath>[0],
    ) => {
      opener.opened.push({ path: args.path, thread: args.thread });
      if (opener.holds === null) actual.openConversationPath(args);
    },
  };
});

afterEach(() => {
  cleanup();
  opener.holds = null;
  opener.opened = [];
});

const session: ChatSession = {
  id: 'task-333',
  agentSlug: agentId('codex'),
  agentName: 'Codex',
  title: 'Contextual active work',
  source: 'manual',
  sourceId: undefined,
  messages: [
    {
      role: 'user',
      content: 'Use the issue',
      attachments: [
        {
          id: 'issue',
          name: 'Issue #333',
          type: 'text/plain',
          size: 20,
          data: 'issue',
        },
      ],
    },
  ],
  input: '',
  attachments: [
    {
      id: 'context',
      name: 'CONTEXT.md',
      type: 'text/markdown',
      size: 42,
      data: 'context',
    },
  ],
  queuedMessages: [],
  status: 'idle',
  createdAt: 1,
  updatedAt: 2,
  inputHistory: [],
  projectSlug: 'station',
  projectName: 'Station',
};

const gitStatus: GitStatusResult = {
  isRepo: true,
  branch: 'feat/contextual-active-work',
  changes: [' M src-ui/src/App.tsx', 'R  old.ts -> new.ts'],
  staged: 1,
  unstaged: 1,
  untracked: 0,
  lastCommit: null,
  ahead: 0,
  behind: 0,
};

/** A chat whose files a contributed layout opens; there is no dock model here. */
const link: MarkdownLinkContextValue = {
  projectSlug: 'station',
  projectId: 'project-station',
  dockProjectSlug: 'station',
  projectRoots: ['/workspace/station'],
  sessionDirectory: '/workspace/station',
  threadId: 'thread-1',
  openPathInMain: () => {},
};

describe('ActiveWorkContextFrame', () => {
  test('shows sourced task, branch, changed files, attachments, and explicit unavailable checks', () => {
    const onOpenProjectContext = vi.fn();
    // The session's own CONTEXT.md, attached again to a later message under
    // the same id: the panel lists one attachment, not one per mention.
    const withRepeatedAttachment: ChatSession = {
      ...session,
      messages: [
        ...session.messages,
        {
          role: 'user',
          content: 'Same context again',
          attachments: [session.attachments[0]],
        },
      ],
    };
    render(
      <ActiveWorkContextFrame
        panel="context"
        isMobile={false}
        session={withRepeatedAttachment}
        gitStatus={gitStatus}
        link={link}
        readsSessionDirectory={false}
        onClose={vi.fn()}
        onOpenProjectContext={onOpenProjectContext}
      />,
    );

    expect(screen.getByText('Contextual active work')).toBeTruthy();
    expect(screen.getByText('feat/contextual-active-work')).toBeTruthy();
    expect(
      screen
        .getAllByRole('listitem')
        .map((attachment) => attachment.textContent),
    ).toEqual(['CONTEXT.md', 'Issue #333']);
    expect(screen.getByText('Checks').nextElementSibling?.textContent).toBe(
      'Unavailable',
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Open project context' }),
    );
    expect(onOpenProjectContext).toHaveBeenCalledOnce();
  });

  test('shows honest unknown states and opens real editor file paths', () => {
    const openPathInMain = vi.fn();
    const openable = { ...link, openPathInMain };
    const { rerender } = render(
      <ActiveWorkContextFrame
        panel="files"
        isMobile={false}
        session={session}
        gitStatus={null}
        link={openable}
        readsSessionDirectory={false}
        onClose={vi.fn()}
        onOpenProjectContext={vi.fn()}
      />,
    );
    expect(screen.getByText('Changed-file status unavailable')).toBeTruthy();
    expect(
      screen.getByText('Changed-file status unavailable').closest('.empty'),
    ).toBeTruthy();

    // A folder that is not a Git repository is a fact, not a failed read.
    rerender(
      <ActiveWorkContextFrame
        panel="files"
        isMobile={false}
        session={session}
        gitStatus={{ isRepo: false }}
        link={openable}
        readsSessionDirectory={false}
        onClose={vi.fn()}
        onOpenProjectContext={vi.fn()}
      />,
    );
    const noRepo = screen
      .getByText('This project has no Git repository')
      .closest('.empty');
    expect(noRepo).toBeTruthy();
    expect(noRepo?.querySelector('.empty__description')).toBeNull();
    expect(screen.queryByText('Changed-file status unavailable')).toBeNull();

    rerender(
      <ActiveWorkContextFrame
        panel="files"
        isMobile={false}
        session={session}
        gitStatus={{
          ...gitStatus,
          changes: [
            ...gitStatus.changes,
            ' M "docs/unsafe path.md"',
            ' M ../outside.ts',
          ],
        }}
        link={openable}
        readsSessionDirectory={false}
        onClose={vi.fn()}
        onOpenProjectContext={vi.fn()}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: /Open src-ui\/src\/App.tsx/ }),
    );
    expect(openPathInMain).toHaveBeenCalledWith(
      'src-ui/src/App.tsx',
      undefined,
    );
    // Each row says what happened to the file, not git's status letters.
    expect(
      Array.from(
        document.querySelectorAll('.active-work-frame__file-status'),
        (badge) => badge.textContent,
      ).slice(0, 2),
    ).toEqual(['Changed', 'Moved']);
    // A rename, a quoted path, and a traversal stay listed but never deep-link.
    for (const displayPath of [
      'old.ts -> new.ts',
      '"docs/unsafe path.md"',
      '../outside.ts',
    ]) {
      const unsafe = screen.getByRole('button', {
        name: `Changed file ${displayPath}`,
      }) as HTMLButtonElement;
      expect(unsafe.disabled).toBe(true);
      expect(unsafe.title).toBe('This path cannot be opened from the list');
    }
  });

  test.each([
    ['no dock and no layout', { openPathInMain: null }, false],
    [
      'a session folder outside the checkout, which the layout cannot read',
      { sessionDirectory: '/worktrees/chat-1' },
      true,
    ],
  ] as const)(
    'lists files without offering to open them: %s',
    (_, change, readsSessionDirectory) => {
      render(
        <ActiveWorkContextFrame
          panel="files"
          isMobile={false}
          session={session}
          gitStatus={gitStatus}
          link={{ ...link, ...change }}
          readsSessionDirectory={readsSessionDirectory}
          onClose={vi.fn()}
          onOpenProjectContext={vi.fn()}
        />,
      );
      const row = screen.getByRole('button', {
        name: 'Changed file src-ui/src/App.tsx',
      }) as HTMLButtonElement;
      expect(row.disabled).toBe(true);
      expect(row.title).toBe('This chat’s files cannot open here');
    },
  );

  // Release 08, 2026-12-24: a chat in a separate copy lists the copy's
  // changed files (with the preview on or off), so a row opens the copy's
  // file, through the chat's own thread, never the Project's of that name.
  test('a chat in a separate copy opens a changed file from the copy', () => {
    opener.holds = true;
    render(
      <ActiveWorkContextFrame
        panel="files"
        isMobile={false}
        session={session}
        gitStatus={gitStatus}
        link={{ ...link, sessionDirectory: '/worktrees/chat-1' }}
        readsSessionDirectory
        onClose={vi.fn()}
        onOpenProjectContext={vi.fn()}
      />,
    );
    // An openable row is named for what it does.
    const row = screen.getByRole('button', {
      name: 'Open src-ui/src/App.tsx',
    }) as HTMLButtonElement;
    expect(row.disabled).toBe(false);
    fireEvent.click(row);
    expect(opener.opened).toEqual([
      { path: 'src-ui/src/App.tsx', thread: 'thread-1' },
    ]);
  });

  test('uses the canonical empty state for a clean working tree', () => {
    const cleanStatus = { ...gitStatus, changes: [] };
    const { container } = render(
      <ActiveWorkContextFrame
        panel="files"
        isMobile={false}
        session={session}
        gitStatus={cleanStatus}
        link={link}
        readsSessionDirectory={false}
        onClose={vi.fn()}
        onOpenProjectContext={vi.fn()}
      />,
    );

    expect(container.querySelector('.active-work-frame__empty')).toBeNull();
    expect(
      screen.getByText('Working tree is clean').closest('.empty'),
    ).toBeTruthy();
  });

  test('mobile enters and contains focus, then restores its trigger on close', () => {
    const onClose = vi.fn();
    const animationFrame: { callback: FrameRequestCallback | null } = {
      callback: null,
    };
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      animationFrame.callback = callback;
      return 1;
    });
    const trigger = document.createElement('button');
    trigger.textContent = 'Task context trigger';
    document.body.append(trigger);
    trigger.focus();
    const { unmount } = render(
      <ActiveWorkContextFrame
        panel="context"
        isMobile
        session={session}
        gitStatus={gitStatus}
        link={link}
        readsSessionDirectory={false}
        onClose={onClose}
        onOpenProjectContext={vi.fn()}
      />,
    );

    const dialog = screen.getByRole('dialog', { name: 'Task context' });
    expect(dialog.classList.contains('responsive-surface-panel')).toBe(true);
    expect(
      dialog.parentElement?.classList.contains('responsive-surface-overlay'),
    ).toBe(true);
    const close = screen.getByRole('button', { name: 'Close task context' });
    const project = screen.getByRole('button', {
      name: 'Open project context',
    });
    // The shared surface takes focus on the dialog itself; the first Tab
    // enters the controls, and the last control wraps to the first.
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(close);
    project.focus();
    fireEvent.keyDown(project, { key: 'Tab' });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(project);
    fireEvent.keyDown(project, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
    unmount();
    expect(document.activeElement).not.toBe(trigger);
    animationFrame.callback?.(0);
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  test('mobile closes on a press on the backdrop, not on a press inside the sheet', () => {
    const onClose = vi.fn();
    render(
      <ActiveWorkContextFrame
        panel="context"
        isMobile
        session={session}
        gitStatus={gitStatus}
        link={link}
        readsSessionDirectory={false}
        onClose={onClose}
        onOpenProjectContext={vi.fn()}
      />,
    );
    const dialog = screen.getByRole('dialog', { name: 'Task context' });
    const overlay = dialog.closest('.responsive-surface-overlay');
    expect(overlay?.classList.contains('responsive-sheet')).toBe(true);

    fireEvent.pointerDown(dialog);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(overlay!);
    expect(onClose).toHaveBeenCalledOnce();
  });

  /**
   * archive#1206 gap 3. This sheet hand-rolled the same
   * `if (returnFocus?.isConnected) returnFocus.focus` as the shared frame and
   * imports only `ResponsiveDialogCloseButton`, so #1187's ancestor fallback
   * never reached it — a trigger removed while the sheet is open still dropped
   * focus to `<body>`. It now goes through `@kontourai/station-shared/return-focus`.
   */
  test('mobile falls back to the nearest surviving ancestor when the trigger is gone', () => {
    const animationFrame: { callback: FrameRequestCallback | null } = {
      callback: null,
    };
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      animationFrame.callback = callback;
      return 1;
    });
    const list = document.createElement('div');
    const row = document.createElement('div');
    const trigger = document.createElement('button');
    row.append(trigger);
    list.append(row);
    document.body.append(list);
    trigger.focus();

    const view = render(
      <ActiveWorkContextFrame
        panel="context"
        isMobile
        session={session}
        gitStatus={gitStatus}
        link={link}
        readsSessionDirectory={false}
        onClose={vi.fn()}
        onOpenProjectContext={vi.fn()}
      />,
    );
    row.remove();

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    view.unmount();
    animationFrame.callback?.(0);

    expect(document.activeElement).toBe(list);
    expect(document.activeElement).not.toBe(document.body);
    expect(list.getAttribute('tabindex')).toBe('-1');
    list.remove();
  });

  test('mobile modal isolates the complete dock background without hiding the sheet', () => {
    const { rerender } = render(
      <>
        <ActiveWorkBackground active>
          <header>Dock header</header>
          <nav>Session tabs</nav>
          <div>Project context triggers</div>
          <main>Conversation</main>
        </ActiveWorkBackground>
        <ActiveWorkContextFrame
          panel="context"
          isMobile
          session={session}
          gitStatus={gitStatus}
          link={link}
          readsSessionDirectory={false}
          onClose={vi.fn()}
          onOpenProjectContext={vi.fn()}
        />
      </>,
    );

    const background = screen.getByText('Dock header').parentElement;
    const dialog = screen.getByRole('dialog', { name: 'Task context' });
    expect(background?.hasAttribute('inert')).toBe(true);
    expect(background?.getAttribute('aria-hidden')).toBe('true');
    expect(background?.contains(screen.getByText('Session tabs'))).toBe(true);
    expect(
      background?.contains(screen.getByText('Project context triggers')),
    ).toBe(true);
    expect(background?.contains(screen.getByText('Conversation'))).toBe(true);
    expect(background?.contains(dialog)).toBe(false);
    expect(dialog.hasAttribute('inert')).toBe(false);
    expect(dialog.getAttribute('aria-hidden')).toBeNull();

    rerender(
      <ActiveWorkBackground active={false}>
        <header>Dock header</header>
      </ActiveWorkBackground>,
    );
    const restored = screen.getByText('Dock header').parentElement;
    expect(restored?.hasAttribute('inert')).toBe(false);
    expect(restored?.getAttribute('aria-hidden')).toBeNull();
  });
});
