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
import { PinToggle } from '../views/customize/PinToggle';
import UnpinHeaderAction from '../views/customize/UnpinHeaderAction';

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

/** A Station that refused a pin operation as one it does not know. */
const refusedAccount: React.ContextType<typeof AccountPreferencesContext> = {
  ...account,
  pinsRefused: true,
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
  '../components/AnchoredMenu.css',
  '../components/project-sidebar/ProjectSidebar.css',
  '../components/project-sidebar/ProjectSidebarBoards.css',
  '../components/project-sidebar/PinnedRows.css',
  '../components/notifications/RowMenu.css',
  '../views/customize/customize.css',
  '../../../packages/sdk/src/components/ActionControl.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);

afterEach(cleanup);

/** The sidebar and its portalled menu as rendered in the document body. */
function sidebarMarkup(openMenu: boolean): string {
  const { unmount } = render(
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
  const html = document.body.innerHTML;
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
            rowHeights: [...document.querySelectorAll('[data-pinned-id]')].map(
              (row) => row.getBoundingClientRect().height,
            ),
          };
        });
      };
      const before = await rows(closed);
      const during = await rows(open);
      // A pin's menu stands beside its name: a row is one control high.
      expect(before.rowHeights).toEqual([32, 32, 32]);
      expect(before.menuPosition).toBeNull();
      expect(during.menuPosition).toBe('fixed');
      expect(during.providers).toBe(before.providers);
      expect(during.tools).toBe(before.tools);
      expect(during.engines).toBe(before.engines);
    } finally {
      await browser.close();
    }
  }, 120_000);

  test('an unavailable header Unpin keeps its reason on screen on a phone, does not light up on hover, and fades like the card Pin', async () => {
    const { container } = render(
      <AccountPreferencesContext.Provider value={refusedAccount}>
        <div style={{ padding: 16, display: 'flex', gap: 16 }}>
          <UnpinHeaderAction id="providers" />
          <PinToggle id="tools" label="Tools" />
          <button
            type="button"
            className="button button--secondary button--small control"
          >
            Control
          </button>
        </div>
      </AccountPreferencesContext.Provider>,
    );
    const markup = container.innerHTML;
    const browser = await chromium.launch();
    try {
      const page = await (
        await browser.newContext({
          viewport: { width: 390, height: 844 },
        })
      ).newPage();
      await page.setContent(`<style>${css}</style>${markup}`);
      const header = page.getByRole('button', { name: 'Unpin from sidebar' });
      const card = page.getByRole('button', { name: 'Pin Tools to sidebar' });
      const look = (label: string) =>
        page.evaluate((name) => {
          const el = document.querySelector(
            `button[aria-label="${name}"], button.customize-unpin`,
          ) as HTMLElement;
          const c = getComputedStyle(el);
          return {
            border: c.borderColor,
            background: c.backgroundColor,
            opacity: c.opacity,
          };
        }, label);
      const resting = await look('');
      // M1: the reason, on focus, lies wholly inside the phone's width.
      await header.focus();
      const reason = await page.evaluate(() => {
        const t = document.querySelector(
          '.customize-unpin-wrap [role="tooltip"]',
        ) as HTMLElement;
        const r = t.getBoundingClientRect();
        return {
          display: getComputedStyle(t).display,
          left: Math.round(r.left),
          right: Math.round(r.right),
          lineHeight: getComputedStyle(t).lineHeight,
          fontSize: getComputedStyle(t).fontSize,
          // The token as this page resolves it, read on the same element.
          leadingToken: getComputedStyle(t)
            .getPropertyValue('--k-leading-normal')
            .trim(),
        };
      });
      expect(reason.display).toBe('block');
      expect(reason.left).toBeGreaterThanOrEqual(0);
      expect(reason.right).toBeLessThanOrEqual(390);
      // P2: the leading is the token's resolved value. The token must exist
      // here (an undefined one would silently fall back to the inherited
      // leading and make any comparison with a literal pass), and the
      // tooltip's computed line-height must be exactly that value times its
      // font size.
      expect(
        reason.leadingToken,
        '--k-leading-normal resolves to nothing on this page',
      ).not.toBe('');
      expect(Number.isFinite(parseFloat(reason.leadingToken))).toBe(true);
      expect(parseFloat(reason.lineHeight)).toBeCloseTo(
        parseFloat(reason.leadingToken) * parseFloat(reason.fontSize),
        1,
      );
      // M2: hovering an unavailable header Unpin changes neither border nor
      // fill. An available secondary button beside it is the proof that the
      // pointer's hover does apply here: it does change.
      const styleOf = (selector: string) =>
        page.evaluate((sel) => {
          const c = getComputedStyle(document.querySelector(sel) as Element);
          return { border: c.borderColor, background: c.backgroundColor };
        }, selector);
      const controlRest = await styleOf('.control');
      const headerRest = await styleOf('.customize-unpin');
      await page.mouse.move(0, 400);
      const hoverOn = async (selector: string) => {
        const box = (await page.locator(selector).boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
          steps: 5,
        });
        await page.waitForTimeout(100);
      };
      await hoverOn('.control');
      expect(await styleOf('.control')).not.toEqual(controlRest);
      await hoverOn('.customize-unpin');
      expect(await styleOf('.customize-unpin')).toEqual(headerRest);
      // P1: one unavailable opacity across the two controls.
      expect(resting.opacity).toBe('0.5');
      const cardOpacity = await card.evaluate(
        (el) => getComputedStyle(el).opacity,
      );
      expect(cardOpacity).toBe('0.5');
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
