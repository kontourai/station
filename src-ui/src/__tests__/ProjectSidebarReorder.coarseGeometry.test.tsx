/**
 * @vitest-environment jsdom
 *
 * archive#3331: a coarse pointer has neither hover nor focus-visible, so the
 * reorder handle was permanently invisible AND permanently active: a finger
 * starting a sidebar scroll inside its zone had the scroll suppressed by
 * `touch-action: none` and could commit a reorder it never asked for. Touch
 * gets a visible handle at the 44px floor, inside a row tall enough that
 * adjacent handles do not overlap, and the project name stops short of it.
 *
 * jsdom evaluates no media query and computes no layout, so this renders the
 * real rows, puts their markup into Chromium with the cascade-resolved
 * `index.css` and `ProjectSidebar.css`, and measures under touch emulation.
 */

import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { cleanup, render } from '@testing-library/react';
import { createPortal } from 'react-dom';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import type { ProjectMetadata } from '../contexts/ProjectsContext';

vi.mock('@kontourai/station-sdk', () => ({
  useProjectLayoutsQuery: () => ({ data: [] }),
  useBoardAvailabilityQuery: () => ({ data: undefined }),
}));

vi.mock('../contexts/NavigationContext', () => {
  const navigation = () => ({
    navigate: vi.fn(),
    setProject: vi.fn(),
    setLayout: vi.fn(),
    pathname: '/',
  });
  return {
    useNavigation: (
      selector?: (state: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
  };
});

import { NewChatAction } from '../components/NewChatAction';
import {
  ChatSidebarSlotsProvider,
  useChatSidebarSlots,
} from '../components/project-sidebar/chat-sidebar-slots';
import { ProjectSidebarRow } from '../components/project-sidebar/ProjectSidebarRow';
import { useProjectListReorder } from '../components/project-sidebar/useProjectListReorder';

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const css = [
  '../index.css',
  '../components/project-sidebar/ProjectSidebar.css',
  '../components/NewChatAction.css',
  '../components/chat-dock/ChatWorkspaceLists.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);

const PROJECTS: ProjectMetadata[] = ['alpha', 'beta'].map((slug) => ({
  id: `id-${slug}`,
  slug,
  // Long enough to ellipsize in the rail, so the name runs as far right as
  // the row lets it.
  name: `${slug} project with a name far too long for the sidebar rail`,
  hasWorkingDirectory: false,
  layoutCount: 0,
  hasKnowledge: false,
}));

function ChatActions() {
  return useChatSidebarSlots().map(({ name, element }) =>
    createPortal(
      name.startsWith('start:') ? (
        <NewChatAction iconOnly size="sm" className="chat-sidebar-group__new" />
      ) : (
        <div className="chat-sidebar-group">A chat</div>
      ),
      element,
      name,
    ),
  );
}

function Rows({ chats }: { chats: boolean }) {
  const { rowReorderProps } = useProjectListReorder(
    PROJECTS.map((project) => project.slug),
    () => {},
  );
  return (
    <>
      {PROJECTS.map((project, index) => (
        <ProjectSidebarRow
          key={project.slug}
          project={project}
          isActive={index === 0}
          activeLayout={null}
          collapsed={false}
          showProjectChats={chats}
          reorder={rowReorderProps(index)}
        />
      ))}
    </>
  );
}

function rowsMarkup(chats = false): string {
  const { container, unmount } = render(
    <ChatSidebarSlotsProvider>
      <Rows chats={chats} />
      {chats && <ChatActions />}
    </ChatSidebarSlotsProvider>,
  );
  const html = container.innerHTML;
  unmount();
  return html;
}

const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);

describe.skipIf(!chromiumAvailable)(
  'the sidebar reorder handle on a coarse pointer (archive#3331)',
  () => {
    let browser: Awaited<ReturnType<typeof chromium.launch>>;
    beforeAll(async () => {
      browser = await chromium.launch();
    });
    afterAll(async () => {
      await browser?.close();
    });
    afterEach(cleanup);

    async function measure(hasTouch: boolean, theme = 'dark', chats = false) {
      // Desktop-sized, so the narrow/short mobile drawer rules stay out of it
      // and only the pointer type differs between the two runs.
      const context = await browser.newContext({
        viewport: { width: 1024, height: 800 },
        hasTouch,
      });
      try {
        const page = await context.newPage();
        await page.setContent(
          `<html data-theme="${theme}"><style>${css}</style><div class="sidebar" style="width:250px">${rowsMarkup(chats)}</div>`,
        );
        return await page.evaluate(() => {
          const box = (element: Element) => {
            const { top, bottom, left, right, height, width } =
              element.getBoundingClientRect();
            const centerHit = element.contains(
              document.elementFromPoint((left + right) / 2, (top + bottom) / 2),
            );
            return { top, bottom, left, right, height, width, centerHit };
          };
          const rows = Array.from(
            document.querySelectorAll('.sidebar__project-row-main'),
          ).map((rowMain) => {
            const handle = rowMain.querySelector('.sidebar__reorder-handle');
            const name = rowMain.querySelector('.sidebar__project-name');
            if (!handle || !name) throw new Error('the row did not render');
            const handleBox = box(handle);
            const newChat = rowMain.querySelector('.chat-sidebar-group__new');
            const disclosure = rowMain.querySelector(
              '.sidebar__project-disclosure',
            );
            return {
              disclosure: disclosure ? box(disclosure) : null,
              newChat: newChat ? box(newChat) : null,
              row: box(rowMain),
              button: box(rowMain.querySelector('.sidebar__project-btn')!),
              handle: handleBox,
              name: box(name),
              opacity: getComputedStyle(handle).opacity,
              touchAction: getComputedStyle(handle).touchAction,
            };
          });
          return {
            coarse: matchMedia('(pointer: coarse)').matches,
            rows,
          };
        });
      } finally {
        await context.close();
      }
    }

    test('the handle is visible, 44px tall, inside its own row, and clear of the name', async () => {
      const { coarse, rows } = await measure(true);
      expect(coarse).toBe(true);
      expect(rows).toHaveLength(2);

      for (const { row, handle, name, opacity, touchAction } of rows) {
        expect(opacity).toBe('1');
        // The handle owns its gesture: without this a finger drag scrolls the
        // sidebar and the browser cancels the pointer, so touch reorder breaks.
        expect(touchAction).toBe('none');
        expect(handle.height).toBeGreaterThanOrEqual(44);
        // The row grew to hold the target, so it does not overhang.
        expect(handle.top).toBeGreaterThanOrEqual(row.top - 0.5);
        expect(handle.bottom).toBeLessThanOrEqual(row.bottom + 0.5);
        expect(name.right).toBeLessThanOrEqual(handle.left);
        expect(handle.centerHit).toBe(true);
      }
      // Adjacent handles tile instead of overlapping.
      expect(rows[0].handle.bottom).toBeLessThanOrEqual(rows[1].handle.top);
    }, 120_000);

    test('the selected project disclosure is 44px square and clear of its name and reorder handle', async () => {
      const { rows } = await measure(true);
      const row = rows[0];
      expect(row.disclosure).not.toBeNull();
      expect(row.disclosure!.width).toBeGreaterThanOrEqual(44);
      expect(row.disclosure!.height).toBeGreaterThanOrEqual(44);
      expect(row.name.right).toBeLessThanOrEqual(row.disclosure!.left);
      expect(row.disclosure!.right).toBeLessThanOrEqual(row.handle.left);
    }, 120_000);

    test('workspace navigation, disclosure and reorder have separate hit areas in both themes', async () => {
      for (const theme of ['dark', 'light']) {
        for (const hasTouch of [false, true]) {
          const { rows } = await measure(hasTouch, theme);
          const { button, disclosure, handle } = rows[0];
          expect(disclosure).not.toBeNull();
          expect(button.right).toBeLessThanOrEqual(disclosure!.left);
          expect(disclosure!.right).toBeLessThanOrEqual(handle.left);
          if (hasTouch) {
            for (const target of [button, disclosure!, handle]) {
              expect(target.width).toBeGreaterThanOrEqual(44);
              expect(target.height).toBeGreaterThanOrEqual(44);
            }
          }
        }
      }
    }, 120_000);

    test('Chat workspace keeps New chat clear of the Project, disclosure and reorder targets at rest', async () => {
      for (const hasTouch of [false, true]) {
        const { rows } = await measure(hasTouch, 'light', true);
        expect(rows).toHaveLength(2);
        for (const { button, disclosure, handle, newChat } of rows) {
          expect(disclosure?.width).toBeGreaterThan(0);
          expect(newChat?.width).toBeGreaterThanOrEqual(hasTouch ? 44 : 28);
          expect(button.right).toBeLessThanOrEqual(disclosure!.left);
          expect(disclosure!.right).toBeLessThanOrEqual(handle.left);
          expect(handle.right).toBeLessThanOrEqual(newChat!.left);
          expect(disclosure?.centerHit).toBe(true);
          expect(newChat?.centerHit).toBe(true);
        }
      }
    }, 120_000);

    test('a fine pointer leaves the handle hidden at rest', async () => {
      const { coarse, rows } = await measure(false);
      expect(coarse).toBe(false);
      for (const { opacity } of rows) expect(opacity).toBe('0');
    }, 120_000);
  },
);

test.skipIf(chromiumAvailable)(
  'sidebar reorder handle geometry — Chromium not installed, cannot verify (archive#3331)',
  () => {
    throw new Error(
      'Playwright Chromium is not installed in this worktree, so the coarse-' +
        'pointer reorder handle could not be measured. This is a missing ' +
        'precondition, not a passing check. Install it with ' +
        '`npm run install:playwright` and re-run.',
    );
  },
);
