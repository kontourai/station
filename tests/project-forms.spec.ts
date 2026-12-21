import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  fulfillStationShellRead,
  mockShellRecoveryStatus,
} from './helpers/station-shell-fixtures';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';
import { installVisualViewportFixture } from './helpers/visual-viewport';

function json(body: unknown, status = 200) {
  return {
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  };
}

async function seedProjectFormRoutes(page: Page) {
  const state = {
    projects: [] as Array<{
      id: string;
      slug: string;
      name: string;
      workingDirectory?: string;
      layouts: unknown[];
    }>,
  };

  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();

    if (path === '/api/system/status') {
      await route.fulfill(
        json({
          ready: true,
          devicePresentation: { deviceClass: 'desktop', hostName: 'Kontour' },
          acp: { connected: false, connections: [] },
          clis: {},
          prerequisites: [],
          providers: {
            configuredChatReady: true,
            configured: [],
            detected: { ollama: false, bedrock: false },
          },
        }),
      );
      return;
    }

    if (path === '/api/system/capabilities') {
      await route.fulfill(
        json({
          runtime: 'voltagent',
          voice: { stt: [], tts: [] },
          context: { providers: [] },
          scheduler: true,
        }),
      );
      return;
    }

    if (path === '/api/auth/status') {
      await route.fulfill(json({ authenticated: true, user: null }));
      return;
    }

    if (path === '/api/branding') {
      await route.fulfill(json({ success: true, data: {} }));
      return;
    }

    if (path === '/api/projects' && method === 'GET') {
      await route.fulfill(json({ success: true, data: state.projects }));
      return;
    }

    if (path === '/api/projects' && method === 'POST') {
      const body = route.request().postDataJSON() as {
        name: string;
        slug: string;
        workingDirectory?: string;
      };
      const project = {
        id: `p-${body.slug}`,
        slug: body.slug,
        name: body.name,
        workingDirectory: body.workingDirectory,
        layouts: [],
      };
      state.projects.push(project);
      await route.fulfill(json({ success: true, data: project }, 201));
      return;
    }

    if (path === '/api/projects/demo' && method === 'GET') {
      await route.fulfill(
        json({
          success: true,
          data: {
            id: 'p-demo',
            slug: 'demo',
            name: 'Demo Project',
            hasWorkingDirectory: false,
            layoutCount: 0,
            hasKnowledge: false,
            createdAt: '2026-07-13T00:00:00.000Z',
            updatedAt: '2026-07-13T00:00:00.000Z',
          },
        }),
      );
      return;
    }

    const projectDetailMatch = path.match(/^\/api\/projects\/([^/]+)$/);
    if (projectDetailMatch && method === 'GET') {
      const project = state.projects.find(
        (entry) => entry.slug === projectDetailMatch[1],
      );
      if (!project) {
        await route.fulfill(json({ success: false, error: 'Not found' }, 404));
        return;
      }
      await route.fulfill(
        json({
          success: true,
          data: {
            ...project,
            hasWorkingDirectory: Boolean(project.workingDirectory),
            layoutCount: 0,
            hasKnowledge: false,
            createdAt: '2026-07-20T00:00:00.000Z',
            updatedAt: '2026-07-20T00:00:00.000Z',
          },
        }),
      );
      return;
    }

    if (path === '/api/templates') {
      await route.fulfill(json({ success: true, data: [] }));
      return;
    }

    if (path === '/api/fs/browse') {
      await route.fulfill(
        json({
          success: true,
          data: {
            path: '/tmp',
            entries: [{ name: 'demo', isDirectory: true }],
          },
        }),
      );
      return;
    }

    if (path === '/api/coding/repos') {
      await route.fulfill(
        json({
          success: true,
          data: {
            workspace: url.searchParams.get('path') ?? '',
            workspaceIsRepo: false,
            repos: [],
          },
        }),
      );
      return;
    }

    if (path === '/api/attention' && (await fulfillStationShellRead(route)))
      return;
    await route.fulfill(json({ success: true, data: [] }));
  });
  await mockShellRecoveryStatus(page);
}

async function fillStable(page: Page, selector: string, value: string) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const locator = page.locator(selector).first();
    try {
      await locator.fill(value, { timeout: 1_000 });
      if ((await locator.inputValue().catch(() => '')) === value) {
        return;
      }
    } catch {}
    await locator.waitFor({ state: 'visible', timeout: 1_000 }).catch(() => {});
  }

  throw new Error(`Failed to fill stable input: ${selector}`);
}

const DEEP_SEGMENTS = Array.from(
  { length: 9 },
  (_, index) => `deeply-nested-directory-segment-${index}`,
).join('/');

/** Working directories past 200 characters, in the shapes that broke #2799. */
const LONG_WORKING_DIRECTORIES = {
  'no spaces': `/private/var/folders/zz/${DEEP_SEGMENTS}/station-project-home`,
  'with spaces': `/Users/someone/Library/Application Support/${DEEP_SEGMENTS.replaceAll('-', ' ')}/station project home`,
  'one unbroken segment': `/tmp/${'unbroken'.repeat(28)}`,
} as const;

/** Serves the `long-path` Project with whatever directory the test sets. */
async function routeLongPathProject(page: Page) {
  const project = { workingDirectory: '' };
  await page.route(/\/api\/projects\/long-path(?:\?|$)/, async (route) => {
    await route.fulfill(
      json({
        success: true,
        data: {
          id: 'p-long-path',
          slug: 'long-path',
          name: 'Long Path Project',
          workingDirectory: project.workingDirectory,
          layouts: [],
          hasWorkingDirectory: true,
          layoutCount: 0,
          hasKnowledge: false,
          createdAt: '2026-07-20T00:00:00.000Z',
          updatedAt: '2026-07-20T00:00:00.000Z',
        },
      }),
    );
  });
  return project;
}

async function expectPathReadsWhole(
  line: Locator,
  value: string,
  context: string,
) {
  const path = await line.evaluate((node) => {
    const selection = window.getSelection()!;
    const range = document.createRange();
    range.selectNodeContents(node);
    selection.removeAllRanges();
    selection.addRange(range);
    const selected = selection.toString();
    selection.removeAllRanges();

    const segments = Array.from(node.querySelector('span')!.childNodes).filter(
      (part) => part.nodeType === Node.TEXT_NODE,
    );
    const textRows = segments.flatMap((part) => {
      range.selectNodeContents(part);
      return Array.from(range.getClientRects(), (rect) => rect.top);
    });
    const leaf = segments.at(-1)!;
    range.selectNodeContents(leaf);
    const leafBox = range.getBoundingClientRect();
    const parent = segments.at(-2)!;
    const end = parent.textContent!.length;
    range.setStart(parent, end - 1);
    range.setEnd(parent, end);
    const lineBox = node.getBoundingClientRect();
    return {
      innerText: (node as HTMLElement).innerText,
      selected,
      textRows,
      line: { left: lineBox.left, right: lineBox.right, width: lineBox.width },
      leaf: {
        left: leafBox.left,
        right: leafBox.right,
        width: leafBox.width,
      },
      separator: {
        right: range.getBoundingClientRect().right,
      },
    };
  });
  expect(path.innerText, `${context}: rendered text`).toBe(value);
  expect(path.selected, `${context}: copied text`).toBe(value);
  expect(
    path.leaf.right,
    `${context}: leaf ends inside the preview`,
  ).toBeLessThanOrEqual(path.line.right + 1);
  if (path.leaf.width > path.line.width) {
    expect(
      Math.abs(path.leaf.right - path.line.right),
      `${context}: the clipped leaf keeps its end`,
    ).toBeLessThanOrEqual(1);
  } else {
    expect(
      path.leaf.left,
      `${context}: a leaf that fits stays whole`,
    ).toBeGreaterThanOrEqual(path.line.left - 0.5);
  }
  expect(
    Math.max(...path.textRows) - Math.min(...path.textRows),
    `${context}: path stays on one line`,
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(path.separator.right - path.leaf.left),
    `${context}: separator adjoins the leaf`,
  ).toBeLessThanOrEqual(1);
}

/** A path that fits is not pushed right by the rtl line: it starts at the left. */
async function expectShortPathStartsLeft(line: Locator, context: string) {
  const { start, left } = await line.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return {
      start: range.getClientRects()[0]!.left,
      left: node.getBoundingClientRect().left,
    };
  });
  expect(
    Math.abs(start - left),
    `${context}: short path starts at the left`,
  ).toBeLessThanOrEqual(1);
}

test.describe('Project forms', () => {
  test.beforeEach(async ({ page }) => {
    await seedProjectFormRoutes(page);
  });

  test('an existing folder suggests a name from its path leaf', async ({
    page,
  }) => {
    const nonexistentProjectRequests: string[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/projects/new') {
        nonexistentProjectRequests.push(request.url());
      }
    });
    await page.goto('/projects/new');

    await expect(
      page.getByRole('heading', { name: 'New Project' }),
    ).toBeVisible();
    await expect.poll(() => nonexistentProjectRequests).toEqual([]);

    await page.getByRole('radio', { name: /^A folder/ }).check();
    await fillStable(page, 'input[placeholder="~/code/my-project"]', '/tmp');

    const nameInput = page.locator('#new-project-name');
    await expect(nameInput).toHaveValue('Tmp');

    await fillStable(page, '#new-project-name', 'Launchpad');
    await page
      .getByRole('button', { name: 'Create project', exact: true })
      .click();

    await expect(page).toHaveURL(/\/projects\/launchpad$/);
    expect(nonexistentProjectRequests).toEqual([]);
  });

  test('project detail and edit routes retain the intended project context', async ({
    page,
  }) => {
    const projectRequests: string[] = [];
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (path === '/api/projects/demo') {
        projectRequests.push(path);
      }
    });

    await page.goto('/projects/demo');
    await expect(
      page.getByRole('tablist', { name: 'Demo Project views' }),
    ).toBeVisible();
    await page.goto('/projects/demo/edit');
    await expect(page).toHaveURL(/\/projects\/demo\/settings$/);
    await expect(page.locator('.project-settings__name-input')).toHaveValue(
      'Demo Project',
    );

    expect(projectRequests.length).toBeGreaterThanOrEqual(2);
  });

  /**
   * #2799, in a real browser: jsdom has no layout, so only Chromium can say
   * whether a long working directory leaves the Workspace section intact. On
   * main the header's identity preview never shrank, so an unbreakable path
   * took the whole row: the description collapsed to a one-word column, the
   * avatar landed on the heading, and the "saved as" pill ran out of the card.
   */
  test('a long working directory leaves the Workspace section header, description and controls intact at 360px, 768px and 1280px (#2799)', async ({
    page,
  }) => {
    // Three paths at three widths, every measurement a browser round trip:
    // about 10s on a quiet host, past the 30s default on a loaded one.
    test.setTimeout(90_000);
    const project = await routeLongPathProject(page);

    const section = page.locator('#section-workspace');
    const box = async (selector: string, context: string) => {
      const rect = await section.locator(selector).boundingBox();
      expect(rect, `${context}: ${selector} box`).not.toBeNull();
      return rect!;
    };
    const intersects = (
      a: { x: number; y: number; width: number; height: number },
      b: { x: number; y: number; width: number; height: number },
    ) =>
      a.x < b.x + b.width &&
      b.x < a.x + a.width &&
      a.y < b.y + b.height &&
      b.y < a.y + a.height;

    // The one-line treatment is for a path. With no directory the preview
    // prints a sentence, which has to wrap rather than be cut at 320px.
    await page.setViewportSize({ width: 320, height: 900 });
    await page.goto('/projects/demo/edit');
    const unset = section.locator('.project-settings__identity-path');
    await expect(unset).toHaveText('No working directory configured');
    expect(
      await unset.evaluate((node) => node.scrollWidth <= node.clientWidth),
      'unset preview text shown whole at 320px',
    ).toBe(true);

    for (const [label, value] of Object.entries(LONG_WORKING_DIRECTORIES)) {
      expect(value.length, `${label}: fixture length`).toBeGreaterThan(200);
      project.workingDirectory = value;
      await page.goto('/projects/long-path/edit');
      await expect(section.locator('#project-working-directory')).toHaveValue(
        value,
      );
      for (const width of [360, 768, 1280]) {
        const context = `${label} at ${width}px`;
        await page.setViewportSize({ width, height: 900 });

        const card = await box(':scope', context);
        const inside = async (selector: string) => {
          const rect = await box(selector, context);
          expect(
            rect.x,
            `${context}: ${selector} left edge`,
          ).toBeGreaterThanOrEqual(card.x - 0.5);
          expect(
            rect.x + rect.width,
            `${context}: ${selector} right edge`,
          ).toBeLessThanOrEqual(card.x + card.width + 0.5);
          return rect;
        };

        // The description keeps a readable measure: on main it was squeezed
        // to the width of its longest word (about 60px) at every width where
        // the header is a row.
        const description = await inside('.page-section__description');
        expect(
          description.width,
          `${context}: description width`,
        ).toBeGreaterThanOrEqual(240);

        // Nothing in the header sits on anything else.
        await expect(
          section.getByRole('heading', { name: 'Workspace', exact: true }),
        ).toBeVisible();
        const title = await inside('.page-section__title');
        const preview = await inside('.project-settings__identity-preview');
        for (const [name, rect] of [
          ['title', title],
          ['description', description],
        ] as const) {
          expect(
            intersects(rect, preview),
            `${context}: identity preview over the ${name}`,
          ).toBe(false);
        }

        const previewPath = section.locator('.project-settings__identity-path');
        await inside('.project-settings__identity-path');
        await expect(previewPath).toHaveAttribute('title', `Kontour: ${value}`);
        await expect(previewPath.locator('.station-path__host')).toHaveText(
          'Kontour',
        );
        const rawPath = previewPath.locator('.station-path__value');
        await expect(rawPath).toHaveText(value);
        expect(
          await rawPath.evaluate((node) => {
            const selection = window.getSelection()!;
            const range = document.createRange();
            range.selectNodeContents(node);
            selection.removeAllRanges();
            selection.addRange(range);
            const text = selection.toString();
            selection.removeAllRanges();
            return text;
          }),
          `${context}: raw path stays copyable`,
        ).toBe(value);
        const pathBox = (await rawPath.boundingBox())!;
        expect(
          pathBox.x + pathBox.width,
          `${context}: path stays inside card`,
        ).toBeLessThanOrEqual(card.x + card.width + 0.5);

        const field = await inside('#project-working-directory');
        expect(field.width, `${context}: input width`).toBeGreaterThan(200);
        if (width === 360) {
          expect(
            field.height,
            `${context}: input touch target`,
          ).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
        }

        expect(
          await page.evaluate(() => {
            const body = document.querySelector('.project-settings__body');
            return (
              document.documentElement.scrollWidth <= window.innerWidth &&
              body !== null &&
              body.scrollWidth <= body.clientWidth
            );
          }),
          `${context}: no horizontal overflow`,
        ).toBe(true);
      }
    }
    project.workingDirectory = '/srv/demo';
    await page.goto('/projects/long-path/edit');
    const short = section.locator(
      '.project-settings__identity-path .station-path__value',
    );
    await expect(short).toHaveText('/srv/demo');
    for (const width of [360, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await expectShortPathStartsLeft(short, `short path at ${width}px`);
    }
  });

  test('the Overview Folder card keeps the full path readable at 360px, 768px and 1280px', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const project = await routeLongPathProject(page);
    for (const value of Object.values(LONG_WORKING_DIRECTORIES)) {
      project.workingDirectory = value;
      await page.goto('/projects/long-path');
      const path = page
        .getByRole('region', { name: 'Folder' })
        .getByText(value, { exact: true });
      for (const width of [360, 768, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(path).toBeVisible();
        expect(
          await path.evaluate((node) => node.scrollWidth - node.clientWidth),
        ).toBeLessThanOrEqual(1);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(width);
      }
    }
  });

  test('the Project working directory keeps its complete text and visible leaf at 360px, 768px and 1280px (#2799)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const project = await routeLongPathProject(page);
    const line = page.locator(
      '#section-workspace .project-settings__identity-path .station-path__value',
    );
    for (const [label, value] of Object.entries(LONG_WORKING_DIRECTORIES)) {
      project.workingDirectory = value;
      await page.goto('/projects/long-path/settings?section=workspace');
      await expect(line).toHaveText(value);
      for (const width of [360, 768, 1280]) {
        const context = `${label} at ${width}px`;
        await page.setViewportSize({ width, height: 900 });
        await expectPathReadsWhole(line, value, context);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
          `${context}: no horizontal overflow`,
        ).toBe(true);
      }
    }
    project.workingDirectory = '/srv/demo';
    await page.goto('/projects/long-path/settings?section=workspace');
    await expect(line).toHaveText('/srv/demo');
    for (const width of [360, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await expectShortPathStartsLeft(line, `short path at ${width}px`);
    }
  });

  for (const viewport of [
    { width: 320, height: 568 },
    { width: 390, height: 844 },
  ]) {
    test(`new project keeps actions reachable with a mobile keyboard at ${viewport.width}px`, async ({
      page,
    }) => {
      await page.emulateMedia({
        colorScheme: viewport.width === 320 ? 'light' : 'dark',
        reducedMotion: viewport.width === 320 ? 'reduce' : 'no-preference',
      });
      await page.setViewportSize(viewport);
      await installVisualViewportFixture(page);
      await page.goto('/projects/new');

      await page.evaluate(() => {
        (
          window as Window & {
            __setTestVisualViewport?: (height: number) => void;
          }
        ).__setTestVisualViewport?.(360);
      });

      const overlay = page.locator('.responsive-surface-overlay');
      await expect(overlay).toHaveCSS('height', '360px');
      await expect(overlay).toHaveCSS('overflow', 'hidden');

      const name = page.getByRole('textbox', { name: 'Name', exact: true });
      await page.getByRole('radio', { name: /^A folder/ }).check();
      await page
        .getByPlaceholder('~/code/my-project')
        .fill('/tmp/keyboard-safe');
      await fillStable(page, '#new-project-name', 'Keyboard-safe project');
      await expect(page.getByText('Recent on this device')).toHaveCount(0);
      await expect(
        page.getByRole('button', { name: 'Browse all' }),
      ).toHaveCount(0);
      await expect(name).toHaveValue('Keyboard-safe project');
      await expect(page.getByPlaceholder('~/code/my-project')).toHaveValue(
        '/tmp/keyboard-safe',
      );

      if (viewport.width === 390) {
        const directory = page.getByPlaceholder('~/code/my-project');
        await directory.fill('/tmp/d');
        const option = page.locator('.path-autocomplete__option', {
          hasText: 'demo',
        });
        await expect(option).toBeVisible();
        expect((await option.boundingBox())?.height).toBeGreaterThanOrEqual(
          MIN_TOUCH_TARGET_PX,
        );
        await name.click();
        await expect(option).toBeHidden();
      }

      const create = page.getByRole('button', {
        name: 'Create project',
        exact: true,
      });
      await create.scrollIntoViewIfNeeded();
      await expect(create).toBeInViewport();

      const panelBox = await page
        .getByRole('dialog', { name: 'New Project' })
        .boundingBox();
      expect(panelBox?.height).toBeLessThanOrEqual(360);
      expect(panelBox?.x).toBeGreaterThanOrEqual(0);
      expect((panelBox?.x ?? 0) + (panelBox?.width ?? 0)).toBeLessThanOrEqual(
        viewport.width,
      );

      await page.setViewportSize({
        width: viewport.height,
        height: viewport.width,
      });
      await page.evaluate(() => {
        (
          window as Window & {
            __setTestVisualViewport?: (height: number) => void;
          }
        ).__setTestVisualViewport?.(280);
      });
      await create.scrollIntoViewIfNeeded();
      await expect(create).toBeInViewport();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
    });
  }

  /**
   * #1014: the folder browser is now reachable from New Project's Working
   * Directory field via a Browse button wired into `PathAutocomplete`
   * itself. This pins the mobile-keyboard case the shared component must
   * not regress: opening the browser must not unmount the form (the #998
   * class — a remount-plus-return-focus race left a stale 200ms blur timer
   * that could dismiss the suggestion dropdown after the fact), so picking a
   * folder must land the value in the field AND leave the suggestion
   * dropdown working afterward.
   */
  test('new project Browse button picks a folder and leaves suggestions working at 390x844 (#998 class)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installVisualViewportFixture(page);
    await page.goto('/projects/new');

    await expect(
      page.getByRole('heading', { name: 'New Project' }),
    ).toBeVisible();

    await page.getByRole('radio', { name: /^A folder/ }).check();
    const directory = page.getByPlaceholder('~/code/my-project');
    const browseButton = page.getByRole('button', { name: 'Browse…' });
    const browseBox = await browseButton.boundingBox();
    expect(browseBox?.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    expect(browseBox?.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);

    await browseButton.click();
    const browser = page.getByRole('dialog', { name: 'Select Folder' });
    await expect(browser).toBeVisible();

    // The dialog must fit inside the reduced mobile viewport, not just the
    // nominal one.
    const browserBox = await browser.boundingBox();
    expect(browserBox?.x).toBeGreaterThanOrEqual(0);
    expect((browserBox?.x ?? 0) + (browserBox?.width ?? 0)).toBeLessThanOrEqual(
      390,
    );

    const entry = browser.getByRole('button', { name: 'demo' });
    await expect(entry).toBeVisible();
    expect((await entry.boundingBox())?.height).toBeGreaterThanOrEqual(
      MIN_TOUCH_TARGET_PX,
    );

    await browser.getByRole('button', { name: 'Select This Folder' }).click();
    await expect(browser).toHaveCount(0);
    await expect(directory).toHaveValue('/tmp/');

    // The #998 class: the form must not have unmounted (and re-mounted) to
    // show the browser, so the suggestion dropdown must still work — a
    // stale blur timer from the remount-plus-return-focus race is what
    // dismissed it historically.
    await directory.fill('/tmp/d');
    const option = page.locator('.path-autocomplete__option', {
      hasText: 'demo',
    });
    await expect(option).toBeVisible();
  });

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 360, height: 800 },
  ]) {
    test(`new project footer clears the last control at ${viewport.width}x${viewport.height} (#959)`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto('/projects/new');

      // Clone with More options open is the tallest form the dialog has.
      await page.getByRole('radio', { name: /^Clone from Git/ }).check();
      await page.getByText('More options').click();
      const last = page.locator('.new-project-modal__options');
      await expect(last).toBeVisible();
      await last.scrollIntoViewIfNeeded();
      const footer = page.locator('.new-project-modal__actions');

      const geometry = await page.evaluate(() => {
        const overlay = document.querySelector('.responsive-surface-overlay');
        const panel = document.querySelector('.new-project-modal');
        const form = document.querySelector('.new-project-modal__form');
        const scroll = document.querySelector(
          '.new-project-modal__draft-scroll',
        );
        const lastControl = document.querySelector(
          '.new-project-modal__options',
        );
        const actions = document.querySelector('.new-project-modal__actions');
        if (!overlay || !panel || !form || !scroll || !lastControl || !actions)
          return null;
        const overlayBox = overlay.getBoundingClientRect();
        const panelBox = panel.getBoundingClientRect();
        const formBox = form.getBoundingClientRect();
        const scrollBox = scroll.getBoundingClientRect();
        const lastBox = lastControl.getBoundingClientRect();
        const actionsBox = actions.getBoundingClientRect();
        return {
          overlayBottom: overlayBox.bottom,
          panelBottom: panelBox.bottom,
          formBottom: formBox.bottom,
          scrollBottom: scrollBox.bottom,
          lastBottom: lastBox.bottom,
          footerTop: actionsBox.top,
          footerBottom: actionsBox.bottom,
          scrollHeight: scroll.scrollHeight,
          clientHeight: scroll.clientHeight,
          overflowY: getComputedStyle(scroll).overflowY,
        };
      });

      expect(geometry).not.toBeNull();
      expect(geometry!.panelBottom).toBeLessThanOrEqual(
        geometry!.overlayBottom,
      );
      expect(geometry!.formBottom).toBeLessThanOrEqual(geometry!.panelBottom);
      expect(geometry!.overflowY).toBe('auto');
      expect(geometry!.scrollHeight).toBeGreaterThan(geometry!.clientHeight);
      // The last control must be reachable and clear of the footer; an exact
      // scroll offset is incidental and changes when fonts or viewport
      // metrics settle.
      expect(geometry!.lastBottom).toBeLessThanOrEqual(
        geometry!.scrollBottom + 1,
      );
      expect(geometry!.scrollBottom).toBeLessThanOrEqual(geometry!.footerTop);
      expect(geometry!.lastBottom).toBeLessThanOrEqual(geometry!.footerTop);
      expect(geometry!.footerBottom).toBeLessThanOrEqual(geometry!.panelBottom);
      await expect(footer).toBeInViewport();
    });
  }

  test('a clone failure keeps Details a full touch target, with its reason beside the address, on a phone', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const records = new Map<string, unknown>();
    await page.route(
      '**/api/projects/repository-acquisitions**',
      async (route) => {
        const request = route.request();
        if (request.method() === 'POST') {
          const body = request.postDataJSON() as { requestId: string };
          const record = {
            request: body,
            phase: 'failed',
            checkoutPath: '',
            error: 'Repository acquisition failed.',
          };
          records.set(body.requestId, record);
          return route.fulfill(json({ success: true, data: record }));
        }
        const id = decodeURIComponent(
          new URL(request.url()).pathname.split('/').pop() ?? '',
        );
        const record = records.get(id);
        return route.fulfill(
          record
            ? json({ success: true, data: record })
            : json({ success: false, error: 'not found' }, 404),
        );
      },
    );
    await page.goto('/projects/new');
    await page
      .locator('.new-project-modal__intent', { hasText: 'Clone from Git' })
      .click();
    await page
      .getByLabel('Repository URL')
      .fill('https://git.example.com/acme/notes-api.git');
    await page
      .getByRole('button', { name: 'Create project', exact: true })
      .click();

    await expect(
      page.getByText("Station couldn't clone this repository."),
    ).toBeVisible();
    const details = page.getByRole('button', { name: 'Details', exact: true });
    await expect(details).toBeVisible();
    expect((await details.boundingBox())?.height).toBeGreaterThanOrEqual(
      MIN_TOUCH_TARGET_PX,
    );
    // The footer's primary is Try again; the block does not repeat it.
    await expect(
      page.getByRole('button', { name: 'Try again', exact: true }),
    ).toHaveCount(1);
    await expect(page.getByLabel('Repository URL')).toHaveAttribute(
      'aria-describedby',
      /.+/,
    );
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(390);
  });

  /**
   * #765 residue (F7-class): two independent audit passes saw real pointer
   * clicks on Create ignored while a programmatic click "worked". The state
   * half — a verdict-less directory check disabling Create under "Try
   * again." copy — is pinned in NewProjectModal.test.tsx. This pins the
   * geometry half at the audit's exact viewport: with the path-suggestion
   * dropdown open (the historical over-painting suspect,
   * PathAutocomplete.tsx), the footer controls must own their
   * own centers (`elementFromPoint` answers "who paints here", the trial
   * click answers "who would receive the event"), and a REAL coordinate
   * click on Create must submit.
   */
  test('new project footer receives real pointer clicks at 1440x900 with the path dropdown open', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/projects/new');
    await expect(
      page.getByRole('heading', { name: 'New Project' }),
    ).toBeVisible();

    // A trailing slash keeps every mocked suggestion eligible, so the
    // dropdown is genuinely open when the pointer goes for the footer.
    await page.getByRole('radio', { name: /^A folder/ }).check();
    await fillStable(page, 'input[placeholder="~/code/my-project"]', '/tmp/');
    await expect(page.locator('.path-autocomplete__option')).toBeVisible();
    await expect(page.locator('#new-project-name')).toHaveValue('Tmp');

    for (const name of ['Cancel', 'Create project']) {
      const control = page.getByRole('button', { name, exact: true });
      const box = await control.boundingBox();
      expect(box, `${name} rendered no box`).toBeTruthy();
      const owner = await page.evaluate(
        ([x, y]) => {
          const element = document.elementFromPoint(x, y);
          return (
            element?.closest('button')?.textContent ??
            (element instanceof HTMLElement ? element.className : 'nothing')
          );
        },
        [box!.x + box!.width / 2, box!.y + box!.height / 2] as const,
      );
      expect(owner, `who paints at ${name}'s center`).toContain(name);
      await control.click({ trial: true, timeout: 3_000 });
    }

    const create = page.getByRole('button', {
      name: 'Create project',
      exact: true,
    });
    const createBox = (await create.boundingBox())!;
    await page.mouse.click(
      createBox.x + createBox.width / 2,
      createBox.y + createBox.height / 2,
    );
    await expect(page).toHaveURL(/\/projects\/tmp$/);
  });
});

test('kept worktree actions fit the phone viewport and reach the touch target floor', async ({
  page,
}) => {
  await seedProjectFormRoutes(page);
  await page.route('**/api/projects/demo/worktrees', async (route) => {
    await route.fulfill(
      json({
        success: true,
        data: {
          kept: [
            {
              conversationId: 'worktree-chat',
              title: 'Review the release',
              path: '/repo/chat',
              branch: 'chat/' + 'long-branch-'.repeat(10),
              lastActivityAt: '2026-07-20T00:00:00.000Z',
              turnRunning: true,
              folderState: 'present',
              canDiscard: true,
              discardPending: false,
            },
          ],
          unrecorded: [
            {
              path: LONG_WORKING_DIRECTORIES['one unbroken segment'],
              branch: 'manual',
              folderName: 'manual checkout',
              removeCommand: `git -C '/repo' worktree remove -- '${LONG_WORKING_DIRECTORIES['one unbroken segment']}'`,
            },
          ],
          repositories: [],
          inventoryLimited: false,
        },
      }),
    );
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/projects/demo/edit?section=thread-execution');
  const list = page.getByRole('region', { name: 'Kept worktrees 1' });
  await expect(list).toBeVisible();
  for (const name of [
    'Review the release',
    'Discard worktree of Review the release',
    'Copy command for manual checkout',
  ]) {
    const action = list.getByRole('button', { name, exact: true });
    await expect(action).toBeVisible();
    const box = await action.boundingBox();
    expect(box?.height, name).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    expect(box?.width, name).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  }
  expect(
    await list.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
});
