/**
 * @vitest-environment jsdom
 *
 * What only a real engine can show about pinned Customize items, measured in
 * Chromium with the cascade-resolved stylesheets (jsdom computes no layout):
 *
 * - an open row menu moves no row. Move up and Move down act on the rows
 *   below the menu, so they must stay where they are while it is open (the
 *   menu is fixed over them, not a block among them);
 * - the Customize list marks a pinned item with an outline pushpin, not a
 *   filled one, while the card's pressed Pin is filled.
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';

const read = { data: [], isSuccess: true, isError: false };
vi.mock('@kontourai/station-sdk', () => ({
  useAgentsQuery: () => ({ data: [] }),
  useSkillsQuery: () => ({ data: [] }),
  useModelConnectionsQuery: () => read,
  useEngineConnectionsQuery: () => read,
  useIntegrationsQuery: () => read,
  useGlobalKnowledgeStatusQuery: () => ({ data: undefined }),
  useRecordNewChatDefaultMutation: () => ({ mutate: vi.fn() }),
  useModelPickerCatalogQuery: () => ({ data: undefined, isLoading: false }),
  useACPConnectionsQuery: () => ({ data: [] }),
  useReconnectACPConnectionMutation: () => ({ mutate: vi.fn() }),
  useReconnectIntegrationMutation: () => ({ mutate: vi.fn() }),
  useTestModelConnectionMutation: () => ({ mutate: vi.fn() }),
  useFeaturePreviewsQuery: () => ({ data: [] }),
  telemetry: { track: vi.fn() },
}));
vi.mock('../hooks/useManagedEngines', () => ({
  useManagedEngineStateFor: () => () => null,
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [],
  useAgentsLoaded: () => true,
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => undefined }));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: '' }),
}));
vi.mock('../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => ({ namespace: null }),
}));
vi.mock('../components/project-sidebar/quietSidebarPreview', () => ({
  useQuietSidebarPreview: () => false,
}));
vi.mock('../views/connections-hub/connection-section-signals', () => ({
  useConnectionSectionSignals: () => ({
    count: () => null,
    problems: () => [],
    needsAttention: () => false,
  }),
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
  useNavigationActions: () => ({ setDockState: vi.fn() }),
}));

import PinnedRows from '../components/project-sidebar/PinnedRows';
import { AccountPreferencesContext } from '../contexts/AccountPreferencesContext';
import { CustomizeNav } from '../views/customize/CustomizeNav';

const account: React.ContextType<typeof AccountPreferencesContext> = {
  status: 'account',
  saving: false,
  retrying: false,
  waitingForConnection: false,
  error: false,
  conflict: false,
  data: {
    schemaVersion: 1,
    values: { customizePins: ['providers', 'tools', 'engines'] },
  },
  save: () => {},
  retry: () => {},
};

function withAccount(node: React.ReactNode) {
  return (
    <AccountPreferencesContext.Provider value={account}>
      {node}
    </AccountPreferencesContext.Provider>
  );
}

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

const css = [
  '../index.css',
  '../components/project-sidebar/ProjectSidebar.css',
  '../components/project-sidebar/ProjectSidebarBoards.css',
  '../components/project-sidebar/PinnedRows.css',
  '../components/notifications/RowMenu.css',
  '../views/customize/customize.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);

afterEach(cleanup);

/** The sidebar body's markup with the pinned rows, the menu closed or open. */
function sidebarMarkup(openMenu: boolean): string {
  const { container, unmount } = render(
    withAccount(
      <nav className="sidebar sidebar--expanded">
        <div className="sidebar__body">
          <PinnedRows
            collapsed={false}
            isMobile={false}
            navigate={() => {}}
            activePath="/"
          />
        </div>
      </nav>,
    ),
  );
  if (openMenu)
    fireEvent.click(screen.getByRole('button', { name: 'Providers actions' }));
  if (openMenu) expect(screen.getByRole('menu')).toBeTruthy();
  const html = container.innerHTML;
  unmount();
  return html;
}

describe.skipIf(!chromiumAvailable)('pinned items, in a real engine', () => {
  test('an open row menu moves no row, and floats over the rows below it', async () => {
    const closed = sidebarMarkup(false);
    const open = sidebarMarkup(true);
    const browser = await chromium.launch();
    try {
      const page = await (
        await browser.newContext({ viewport: { width: 1440, height: 900 } })
      ).newPage();
      const rows = async (markup: string) => {
        await page.setContent(`<style>${css}</style>${markup}`);
        return page.evaluate(() => {
          const top = (id: string) =>
            document
              .querySelector(`[data-pinned-id="${id}"]`)
              ?.getBoundingClientRect().top;
          const menu = document.querySelector('[role="menu"]');
          return {
            providers: top('providers'),
            tools: top('tools'),
            engines: top('engines'),
            menuPosition: menu ? getComputedStyle(menu).position : null,
          };
        });
      };
      const before = await rows(closed);
      const during = await rows(open);
      expect(during.menuPosition).toBe('fixed');
      expect(during.providers).toBe(before.providers);
      expect(during.tools).toBe(before.tools);
      expect(during.engines).toBe(before.engines);
    } finally {
      await browser.close();
    }
  }, 120_000);

  test('the list marks a pinned item with an outline pushpin, and the card’s pressed Pin is filled', async () => {
    const { container } = render(
      withAccount(
        <>
          <CustomizeNav activeId="customize" />
          <button
            type="button"
            className="customize-card__pin customize-card__pin--on"
          >
            <svg aria-hidden="true" fill="none" viewBox="0 0 16 16">
              <path d="M6 2h4" />
            </svg>
          </button>
        </>,
      ),
    );
    const markup = container.innerHTML;
    const browser = await chromium.launch();
    try {
      const page = await (await browser.newContext()).newPage();
      await page.setContent(`<style>${css}</style>${markup}`);
      const fills = await page.evaluate(() => ({
        list: getComputedStyle(
          document.querySelector('.customize-item__pin svg') as Element,
        ).fill,
        card: getComputedStyle(
          document.querySelector('.customize-card__pin--on svg') as Element,
        ).fill,
      }));
      expect(fills.list).toBe('none');
      expect(fills.card).not.toBe('none');
    } finally {
      await browser.close();
    }
  }, 120_000);
});
