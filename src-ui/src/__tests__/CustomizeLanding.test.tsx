/**
 * @vitest-environment jsdom
 *
 * The Customize landing's way to Apps. Apps is not a Customize item, and
 * until the sidebar preview is on by default this note is its standing
 * door, so it must be there with the preview on or off, stay out of the
 * item list, open Apps in place, and be a 44px target on a phone.
 */

import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';

const flags = vi.hoisted(() => ({ current: new Set<string>() }));
const navigate = vi.hoisted(() => vi.fn());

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
vi.mock('../hooks/useActiveChatSessions', () => ({
  useLaunchChat: () => vi.fn(),
}));
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => flags.current,
}));
vi.mock('../views/connections-hub/connection-section-signals', () => ({
  useConnectionSectionSignals: () => ({
    count: () => null,
    problems: () => [],
    needsAttention: () => false,
  }),
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate }),
  useNavigationActions: () => ({ setDockState: vi.fn() }),
}));

import { CustomizeLanding } from '../views/customize/CustomizeLanding';
import { STATION_PATH } from '../views/station/station-sections';

afterEach(() => {
  cleanup();
  navigate.mockReset();
  flags.current = new Set();
});

describe('the Customize landing links to Apps', () => {
  test('Elsewhere contains the Apps and Station card links and both open from the keyboard', async () => {
    const user = userEvent.setup();
    render(<CustomizeLanding />);

    const elsewhere = within(
      screen.getByRole('region', { name: /^Elsewhere/ }),
    );
    expect(elsewhere.getAllByRole('heading', { level: 3 })).toHaveLength(2);
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(8);
    const apps = elsewhere.getByRole('link', { name: 'Apps' });
    const station = elsewhere.getByRole('link', { name: 'Station' });
    for (const [link, path] of [
      [apps, '/apps'],
      [station, STATION_PATH],
    ] as const) {
      expect(link.getAttribute('href')).toBe(path);
      expect(
        link.closest('h3')?.closest('li')?.classList.contains('customize-card'),
      ).toBe(true);
    }

    station.focus();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(apps);
    await user.keyboard('{Enter}');
    expect(navigate).toHaveBeenLastCalledWith('/apps');
    await user.tab();
    expect(document.activeElement).toBe(station);
    await user.keyboard('{Enter}');
    expect(navigate).toHaveBeenLastCalledWith(STATION_PATH);
  });

  test('a modified click is left to the browser', () => {
    render(<CustomizeLanding />);
    fireEvent.click(screen.getByRole('link', { name: 'Apps' }), {
      metaKey: true,
    });
    expect(navigate).not.toHaveBeenCalled();
  });
});

const REPO_ROOT = resolve(import.meta.dirname, '../../../');
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
if (chromiumRequired() && !chromiumAvailable)
  throw new Error('Chromium is required for this run and is not installed');

// jsdom evaluates no media query and computes no layout: put the rendered
// landing into Chromium with the cascade-resolved stylesheets and measure.
describe.skipIf(!chromiumAvailable)(
  'the Apps link on a phone, in a real engine',
  () => {
    test('is at least 44px tall and 44px wide', async () => {
      const css = ['../index.css', '../views/customize/customize.css']
        .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
        .join('\n');
      assertNoImportsSurvive(css);
      const { container } = render(<CustomizeLanding />);
      const markup = container.innerHTML;
      const browser = await chromium.launch();
      try {
        const context = await browser.newContext({
          viewport: { width: 390, height: 844 },
          hasTouch: true,
        });
        const page = await context.newPage();
        await page.setContent(`<style>${css}</style>${markup}`);
        const target = await page.evaluate(() => {
          const link = document.querySelector('a[href="/apps"]');
          if (!link) throw new Error('the Apps link did not render');
          const box = link.getBoundingClientRect();
          return { height: box.height, width: box.width };
        });
        expect(target.height).toBeGreaterThanOrEqual(44);
        // A one-word link is narrower than the floor unless it is given one.
        expect(target.width).toBeGreaterThanOrEqual(44);
      } finally {
        await browser.close();
      }
    }, 120_000);
  },
);
