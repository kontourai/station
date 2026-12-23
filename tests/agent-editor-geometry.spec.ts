/**
 * Browser geometry for the archived editor composition (archive#4521).
 * These are real shared components and styles in a synthetic header. The
 * current AgentPage uses ActionOverflowMenu. Its phone flow is exercised
 * separately in agents-copy-existing.spec.ts.
 */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import {
  assertNoImportsSurvive,
  resolveCssImports,
} from './helpers/css-cascade-fixture';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const ORIGIN = 'http://agent-editor.localhost/';
const styles = [
  'src-ui/src/index.css',
  'src-ui/src/views/editor-layout.css',
  'src-ui/src/components/ResponsiveDialogSurface.css',
  'src-ui/src/components/DetailHeader.css',
  'src-ui/src/components/StatusChip.css',
  'src-ui/src/components/badges/EngineChip.css',
  'src-ui/src/components/AgentReadinessCell.css',
]
  .map((relative) => resolveCssImports(join(REPO_ROOT, relative)))
  .join('\n');
assertNoImportsSurvive(styles);

type Scenario = 'popover' | 'title-with-badge' | 'title-with-compact-badge';

const HARNESS_SOURCE = `
import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from './src-ui/src/components/ResponsiveDialogSurface';
import { DetailHeader } from './src-ui/src/components/DetailHeader';
import { EngineChip } from './src-ui/src/components/badges/EngineChip';
import { AgentReadinessCell } from './src-ui/src/components/AgentReadinessCell';

function PopoverHarness() {
  const [showOverflow, setShowOverflow] = useState(false);
  const overflowTriggerRef = useRef(null);
  return (
    <div id="page" style={{ minHeight: '2400px' }}>
      <div
        className="detail-header"
        style={{ position: 'sticky', top: 0, background: '#fff' }}
      >
        <div className="detail-header__left">
          <div className="detail-header__identity">
            <div className="detail-header__title-row">
              <h2 className="detail-header__title">Station</h2>
            </div>
          </div>
        </div>
        <div className="detail-header__actions">
          <button
            ref={overflowTriggerRef}
            type="button"
            className="editor-btn"
            aria-haspopup="menu"
            aria-expanded={showOverflow}
            onClick={() => setShowOverflow(true)}
          >
            More actions
          </button>
          {showOverflow && (
            <ResponsiveDialogSurface
              ariaLabel="Agent actions"
              onClose={() => setShowOverflow(false)}
              historyMode="none"
              returnFocusTarget={overflowTriggerRef.current}
              anchorRef={overflowTriggerRef}
              overlayClassName="agent-actions-overlay"
              panelClassName="agent-actions-panel"
            >
              <ResponsiveDialogHeader
                title="Agent actions"
                closeLabel="Close agent actions"
                onClose={() => setShowOverflow(false)}
              />
              <div role="menu">
                <button type="button" role="menuitem">Duplicate</button>
                <button type="button" role="menuitem">Delete</button>
              </div>
            </ResponsiveDialogSurface>
          )}
        </div>
      </div>
    </div>
  );
}

function TitleHarness({ compact }) {
  const agent = {
    slug: 'station',
    name: 'Station',
    available: false,
    unavailableReason: 'No enabled LLM provider connection is configured.',
    unavailableFix: { kind: 'model-connection' },
  };
  return (
    <DetailHeader
      title="Station"
      titleAccessory={
        <>
          <EngineChip engine={{ name: 'Station' }} />
          <AgentReadinessCell agent={agent} part="status" compact={compact} />
        </>
      }
    >
      <button type="button" className="editor-btn">Chat</button>
      <button type="button" className="editor-btn">More actions</button>
      <button
        type="button"
        className="editor-btn editor-btn--primary agent-editor__save-btn"
      >
        Save changes
      </button>
    </DetailHeader>
  );
}

const scenario = window.__scenario;
const root = document.getElementById('root');
if (scenario === 'popover') {
  createRoot(root).render(<PopoverHarness />);
} else {
  createRoot(root).render(
    <TitleHarness compact={scenario === 'title-with-compact-badge'} />,
  );
}
`;

let harnessScript = '';

test.beforeAll(async () => {
  const result = await build({
    stdin: {
      contents: HARNESS_SOURCE,
      resolveDir: REPO_ROOT,
      loader: 'tsx',
    },
    bundle: true,
    format: 'iife',
    jsx: 'automatic',
    define: {
      'process.env.NODE_ENV': '"production"',
      'import.meta.env': '{"DEV":false}',
    },
    loader: { '.css': 'empty' },
    write: false,
    platform: 'browser',
  });
  harnessScript = result.outputFiles[0].text;
  // A bundle that silently resolved to nothing would make every assertion
  // below vacuous.
  expect(harnessScript).toContain('agent-actions-overlay');
});

async function mount(page: Page, scenario: Scenario) {
  // Navigation reads localStorage at import time. Give it a real origin
  // without contacting a server, and load only the bundled fonts we measure.
  await page.route('**/*', rejectUnexpectedFixtureRequest);
  await page.route(
    /^http:\/\/agent-editor\.localhost\/fonts\/(?:dm-sans|jetbrains-mono|fraunces|hanken-grotesk|ibm-plex-mono)-[a-z0-9-]+\.woff2$/,
    (route) => {
      const { pathname } = new URL(route.request().url());
      const source = /^\/fonts\/(dm-sans|jetbrains-mono)-/.test(pathname)
        ? 'src-ui/public'
        : 'node_modules/@kontourai/ui/tokens';
      return route.fulfill({
        path: join(REPO_ROOT, source, pathname),
        contentType: 'font/woff2',
      });
    },
  );
  await page.route(ORIGIN, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
<body style="margin:0"><div id="root"></div></body>`,
    }),
  );
  await page.goto(ORIGIN);
  await page.addStyleTag({ content: styles });
  await page.evaluate((name) => {
    (window as unknown as { __scenario: string }).__scenario = name;
  }, scenario);
  await page.addScriptTag({ content: harnessScript });
  await expect(page.locator('.detail-header')).toBeVisible();
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

function statusChip(page: Page) {
  return page.locator('.agent-readiness__status');
}

test.describe('the "Agent actions" popover anchors to its trigger (station#4521 item 3)', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('opens directly below the "More actions" button, not centered mid-screen', async ({
    page,
  }) => {
    await mount(page, 'popover');
    // Measure the sticky trigger after scrolling its page.
    await page.evaluate(() => window.scrollTo(0, 800));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(800);

    const trigger = page.getByRole('button', { name: 'More actions' });
    await expect(trigger).toBeVisible();
    const triggerBox = await trigger.boundingBox();
    expect(triggerBox, 'trigger has no box').not.toBeNull();

    await trigger.click();
    const dialog = page.getByRole('dialog', { name: 'Agent actions' });
    await expect(dialog).toBeVisible();
    await dialog.evaluate(async (panel) => {
      await Promise.all(
        panel.getAnimations().map((animation) => animation.finished),
      );
    });
    const panelBox = await dialog.boundingBox();
    expect(panelBox, 'popover panel has no box').not.toBeNull();

    // Anchored: the panel's own top sits at (or just below) the trigger's
    // bottom edge, not somewhere unrelated to it.
    expect(panelBox!.y).toBeGreaterThanOrEqual(
      triggerBox!.y + triggerBox!.height - 1,
    );
    expect(panelBox!.y).toBeLessThan(triggerBox!.y + triggerBox!.height + 40);

    // Not vertically centered in the viewport (900px tall — a centered
    // dialog, e.g. the un-anchored `Dialog`/`station-dialog` fallback this
    // popover used to render as, would land with its vertical midpoint near
    // y=450). The trigger sits near the top of the (scrolled) viewport, so
    // an anchored popover's midpoint must be well above that.
    const panelMidY = panelBox!.y + panelBox!.height / 2;
    expect(panelMidY).toBeLessThan(450 - 60);

    // Horizontally near the trigger too (clamped to the trigger's right
    // edge — not, say, centered on the viewport's horizontal midpoint).
    expect(
      Math.abs(
        panelBox!.x + panelBox!.width - (triggerBox!.x + triggerBox!.width),
      ),
    ).toBeLessThan(20);
  });
});

test.describe('the header title does not truncate once the caution chip is compacted (station#4521 items 1/4)', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('WITH the long-reason badge (the pre-fix shape): the agent name clips', async ({
    page,
  }) => {
    await mount(page, 'title-with-badge');
    await expect(statusChip(page)).toBeVisible();
    expect(await statusChip(page).textContent()).toContain(
      'No enabled LLM provider',
    );
    const title = page.locator('.detail-header__title');
    await expect(title).toBeVisible();
    const overflow = await title.evaluate(
      (el) => el.scrollWidth > el.clientWidth,
    );
    expect(
      overflow,
      'the fixture must reproduce genuine clipping for the fixed case below to prove anything',
    ).toBe(true);
  });

  test('WITH the compact chip (the current header): the chip still reads caution, and "Station" renders in full', async ({
    page,
  }) => {
    await mount(page, 'title-with-compact-badge');
    // The design ruling this replaced "drop the chip entirely" with: the
    // chip still renders — just shortened — so a caution row still reads
    // caution at a glance.
    await expect(statusChip(page)).toBeVisible();
    await expect(statusChip(page)).toHaveClass(/status-pill--caution/);
    expect(await statusChip(page).textContent()).toBe('Not set up');
    const title = page.locator('.detail-header__title');
    await expect(title).toBeVisible();
    await expect(title).toHaveText('Station');
    const overflow = await title.evaluate(
      (el) => el.scrollWidth > el.clientWidth,
    );
    expect(overflow, 'the agent name must not be clipped').toBe(false);
  });
});
