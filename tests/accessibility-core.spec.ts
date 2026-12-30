import { expect, type Locator, type Page } from '@playwright/test';
import {
  expectNoBlockingAccessibilityViolations,
  getBlockingAccessibilityViolations,
} from './helpers/accessibility';
import { contrastRatio } from './helpers/color-contrast';
import { firstRunEngines } from './helpers/first-run-engines-fixture';
import { test } from './helpers/fixture-audit';
import { stageStoredInstruction } from './helpers/stored-station-instruction';

const project = {
  id: 'project-a11y',
  slug: 'a11y-demo',
  name: 'Accessibility Demo',
  hasWorkingDirectory: true,
  workingDirectory: '/workspace/a11y-demo',
  layoutCount: 0,
  hasKnowledge: false,
  agents: [],
  createdAt: '2026-07-13T00:00:00.000Z',
  updatedAt: '2026-07-13T00:00:00.000Z',
};

function json(data: unknown) {
  return {
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ success: true, data }),
  };
}

async function mockCoreApp(page: Page, firstRun = false) {
  // Keep the managed Station's real boot, authority and inventory shapes.
  // Only the project and first-run readiness are staged for these visits.
  await page.route('**/api/**', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/system/status') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ready: !firstRun,
          acp: { connected: false, connections: [] },
          clis: {},
          prerequisites: [],
          providers: {
            configuredChatReady: !firstRun,
            configured: [],
            detected: { ollama: false, bedrock: false },
          },
          capabilities: {
            chat: { ready: !firstRun, source: firstRun ? null : 'fixture' },
          },
          recommendation: firstRun
            ? {
                code: 'unconfigured',
                type: 'connections',
                actionLabel: 'Review connections',
                title: 'No usable AI path is configured yet',
                detail: 'Choose a connection to start using Station.',
              }
            : undefined,
        }),
      });
      return;
    }
    if (path === '/api/projects') {
      await route.fulfill(json(firstRun ? [] : [project]));
      return;
    }
    if (firstRun && path === '/api/connections/agents') {
      await route.fulfill(json(firstRunEngines));
      return;
    }
    if (path === `/api/projects/${project.slug}`) {
      await route.fulfill(json(project));
      return;
    }
    if (path === `/api/projects/${project.slug}/layouts`) {
      await route.fulfill(json([]));
      return;
    }
    await route.fallback();
  });
}

test.describe('core journey accessibility gate', () => {
  test('first-run setup has no unaccepted serious or critical violations', async ({
    page,
  }) => {
    // #1046: same measurement artifact the surface loop below documents —
    // the first-run Home is `/`'s own `.route-transition`-wrapped
    // HomeView, whose `route-enter` entrance starts at `opacity: 0`. Landing
    // an axe scan mid-entrance intermittently flagged real, passing token
    // pairs (`.home-view__eyebrow`'s --text-muted-on-bg-primary was 5.16:1
    // steady-state, 5.31:1 from @kontourai/ui 1.17; the same run measured
    // 3.97:1 mid-fade). Pinning reduced
    // motion here removes the artifact the same way it does for the
    // surface-loop tests; it weakens no assertion and allowlists nothing.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await mockCoreApp(page, true);
    await page.goto('/');
    await expect(
      page.getByRole('heading', { name: 'Start your first conversation' }),
    ).toBeVisible({ timeout: 20_000 });
    // A rendered engine row, so the scan covers what the first-run Home lists.
    await expect(page.getByTestId('home-found-engines')).toContainText(
      'Claude Code',
    );
    await expect(page.getByTestId('home-found-engines')).toContainText(
      'Sign-in not checked',
    );
    await expectNoBlockingAccessibilityViolations(page, 'first-run');
  });

  for (const surface of [
    {
      name: 'shell',
      path: `/projects/${project.slug}`,
      ready: (page: Page) =>
        page.getByRole('heading', { name: project.name, level: 2 }),
    },
    {
      name: 'agents',
      path: '/agents',
      ready: (page: Page) =>
        page.getByRole('heading', { name: 'Agents', level: 1, exact: true }),
    },
    {
      name: 'customize',
      path: '/customize',
      // The landing's own item list, which renders once the route's chunk has
      // resolved, rather than the shell chrome that is there either way.
      ready: (page: Page) => page.locator('.customize-landing'),
    },
    {
      name: 'skills',
      path: '/skills',
      ready: (page: Page) =>
        page.getByRole('tab', { name: 'Your skills', exact: true }),
    },
    {
      name: 'settings',
      path: '/settings',
      // General is the Settings landing page. Wait for its own content
      // before axe checks Settings.
      ready: (page: Page) =>
        page.getByRole('heading', {
          name: 'Your account',
          exact: true,
          level: 2,
        }),
    },
  ]) {
    test(`${surface.name} has no unaccepted serious or critical violations`, async ({
      page,
    }) => {
      // The route body mounts inside `.route-transition`, whose `route-enter`
      // entrance starts at `opacity: 0`
      // (`app-shell/route-transition.css:14-33`), and axe multiplies a text
      // node's foreground alpha by every ancestor's accumulated opacity. An
      // audit that lands mid-entrance reports the whole route body at ~1:1 —
      // Settings produced 22 `color-contrast` "violations" for token pairs that
      // measure 4.7:1 to 15.9:1, and the flagged set was exactly the visible
      // subtree of that one wrapper. Reduced motion pins it at `opacity: 1`
      // outright. This removes a measurement artifact; it weakens no assertion
      // and allowlists nothing (`helpers/accessibility-exceptions.ts` stays
      // empty).
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await mockCoreApp(page);
      await page.goto(surface.path);
      await expect(page.locator('.app-toolbar')).toBeVisible();
      // `.app-toolbar` is shell chrome on every route and resolves before the
      // audited route's own chunk mounts, so it proves nothing about the
      // surface axe is about to read. Anchor on something the surface itself
      // renders, so a route that never arrives fails here instead of being
      // audited as an empty frame.
      await expect(surface.ready(page)).toBeVisible({ timeout: 15_000 });
      await expectNoBlockingAccessibilityViolations(page, surface.name);
    });
  }

  test('the gate rejects a seeded critical semantic violation', async ({
    page,
  }) => {
    await page.setContent(
      '<main><button id="seeded-violation"></button></main>',
    );
    const violations = await getBlockingAccessibilityViolations(
      page,
      'negative-control',
    );
    expect(violations.map((violation) => violation.id)).toContain(
      'button-name',
    );
  });

  test('keyboard focus has a visible indicator in the shell', async ({
    page,
  }) => {
    await mockCoreApp(page);
    await page.goto(`/projects/${project.slug}`);
    const trigger = page.getByRole('button', { name: 'New Project' });
    await trigger.focus();
    await expect(trigger).toBeFocused();
    expect(
      await trigger.evaluate((element) => {
        const style = getComputedStyle(element);
        return (
          element.matches(':focus-visible') &&
          ((style.outlineStyle !== 'none' &&
            Number.parseFloat(style.outlineWidth) > 0) ||
            style.boxShadow !== 'none')
        );
      }),
    ).toBe(true);
  });

  test('New Project traps focus, closes with Escape, and restores its trigger', async ({
    page,
  }) => {
    // #1046: the same `.route-transition`/entrance-opacity measurement
    // artifact the surface loop above documents also applies to
    // `ResponsiveDialogSurface`'s own `responsive-surface-panel-enter`
    // (opacity 0 -> 1 over `--motion-base`) — an axe scan landing right as
    // `dialog` becomes visible can catch it mid-fade and report a passing
    // token pair as failing (measured once: `#new-project-directory`'s
    // label/input pair, which passes steady-state). Reduced motion collapses
    // that animation to 0.01ms (tokens.css), removing the artifact without
    // touching focus-trap behavior, which is purely keyboard-driven below.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await mockCoreApp(page);
    await page.goto(`/projects/${project.slug}`);
    const trigger = page.getByRole('button', { name: 'New Project' });
    await trigger.focus();
    await trigger.press('Enter');

    const dialog = page.getByRole('dialog', { name: 'New Project' });
    await expect(dialog).toBeVisible();
    await expectNoBlockingAccessibilityViolations(page, 'new-project-modal');

    // Read once per keypress. A later render can pull escaped focus back
    // before a retry sees it (archive#1149). Check actual destinations so
    // the radio group is one stop and collapsed fields count for none.
    const checkFocus = async (key: string, target: Locator, inside = true) => {
      const state = await target.evaluateAll((matches) => {
        const active = document.activeElement;
        return {
          focused: matches.length === 1 && matches[0] === active,
          inside: !!active?.closest('[role="dialog"], dialog'),
        };
      });
      console.log('New Project focus', key, target.toString(), state);
      expect(state, `${key} to ${target}`).toEqual({ focused: true, inside });
    };
    const press = async (key: string, target: Locator) => {
      await page.keyboard.press(key);
      await checkFocus(key, target);
    };
    const button = (name: string | RegExp) =>
      dialog.getByRole('button', { name });
    const close = button('Close new project');
    const cancel = button('Cancel');
    const change = button('Change');
    const more = dialog.locator('details > summary', {
      hasText: 'More options',
    });
    const description = dialog.getByRole('textbox', { name: 'Description' });
    const station = dialog.getByRole('combobox', { name: 'Runs on' });

    await checkFocus('Enter', dialog.getByRole('textbox', { name: 'Name' }));
    await expect(button('Create project')).toBeDisabled();
    await expect(description).toBeHidden();
    await press('Shift+Tab', button(/^Choose project icon/));
    await press(
      'Shift+Tab',
      dialog.getByRole('radio', { name: /^Start empty/, checked: true }),
    );
    await press('Shift+Tab', close);

    // Cross both boundaries with Create disabled. An escape to the shell
    // or to the browser chrome must fail at the key that caused it.
    await press('Shift+Tab', cancel);
    await press('Tab', close);
    await press('Shift+Tab', cancel);

    await press('Shift+Tab', more);
    await press('Shift+Tab', change);
    await press('Tab', more);
    await press('Tab', cancel);
    await press('Shift+Tab', more);
    await press('Enter', more);
    await expect(description).toBeVisible();
    await press('Tab', description);
    await press('Tab', station);
    await press('Tab', cancel);
    await press('Tab', close);
    await press('Shift+Tab', cancel);
    await press('Shift+Tab', station);
    await press('Shift+Tab', description);
    await press('Shift+Tab', more);
    await press('Shift+Tab', change);
    await press('Tab', more);

    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await expect(trigger).toBeFocused();
    await checkFocus('Escape', trigger, false);
  });

  test('ConfirmModal traps focus, closes with Escape, and restores its trigger', async ({
    page,
  }) => {
    // The assertion shape above, applied to the app's most-used dialog. Until
    // archive#1110 not one of ConfirmModal's 22 call sites had focus coverage,
    // which is why `aria-modal="true"` sat on a dialog whose second Tab landed
    // in the app chrome behind it and whose close stranded focus on <body>.
    // Settings' "Reset Station settings" is a plain, hermetic instance of it.
    // #1046: pin reduced motion for the same reason as the New Project
    // dialog test above — it collapses `ResponsiveDialogSurface`'s entrance
    // fade so the axe scan below can't land mid-animation. This is
    // independent of (and precedes) the theme/transition handling further
    // down, which targets the danger button's `color`/`background-color`
    // transition, not this dialog-open animation.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await mockCoreApp(page);
    await stageStoredInstruction(page);
    await page.goto('/settings?view=advanced');
    await expect(page.locator('.app-toolbar')).toBeVisible();

    const trigger = page.getByRole('button', {
      name: 'Reset Station settings',
    });
    await expect(trigger).toBeEnabled();
    await trigger.scrollIntoViewIfNeeded();
    await trigger.focus();
    await trigger.press('Enter');

    const dialog = page.getByRole('alertdialog', {
      name: 'Reset Station settings',
    });
    await expect(dialog).toBeVisible();
    // Armed by archive#1125 (filed from archive#1110 rather than buried): this audit
    // used to report `.button--danger` at 2.78:1 (#ffffff on dark's
    // --error-text, #ff6b6b) and so was left out with a pointer to the token
    // decision. `--error-fill` settles it, and running the audit here is what
    // pins the only danger-button surface any audited spec renders.
    await expectNoBlockingAccessibilityViolations(page, 'confirm-modal-danger');
    // ...in BOTH themes (archive#1187): `--error-fill` is declared
    // inside the block that opens `:root, [data-theme="dark"]`, and the light
    // block deliberately omits it. It resolves correctly today — but if that
    // selector is ever split, or a light override of the error family is added,
    // `var(--error-fill)` becomes undefined in light, the whole `background`
    // declaration is invalid at computed-value time, and you get white text on
    // a transparent fill. The audit above runs the default theme only, so
    // nothing would have caught it. This is what makes "both themes" a claim
    // the suite enforces rather than one the PR body asserts.
    // `exact` matters here, and only started to. Every `Dialog` now renders a
    // close button whose accessible name is `Close ${title}`
    // (`ConfirmModal.tsx:90` → `Dialog.tsx:127`), so inside the "Reset
    // Station settings" dialog the substring match that `getByRole` does by
    // default resolves BOTH `Close Reset Station settings` and the danger
    // button, and
    // `contrastRatio` fails on strict mode rather than measuring anything.
    // Anchoring on the exact confirm label keeps this pointed at the button
    // whose contrast archive#1246 is about.
    const dangerButton = dialog.getByRole('button', {
      name: 'Reset',
      exact: true,
    });
    // `.button` animates `color` and `background-color` over `--motion-base`,
    // so a reading taken immediately after the `data-theme` flip returns the
    // PREVIOUS theme's button. That made this loop inert for exactly the
    // regression the comment above describes: injecting a light-only
    // `--error-fill: initial` — white text on a transparent fill, a measured
    // 1.0:1 — left this test green, because the light iteration was still
    // measuring the dark button. Removing the transition makes each iteration
    // measure the theme it names.
    await page.addStyleTag({
      content: '*, *::before, *::after { transition: none !important; }',
    });
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((value) => {
        document.documentElement.setAttribute('data-theme', value);
      }, theme);
      expect(
        await contrastRatio(dangerButton),
        `danger button contrast in ${theme} theme`,
      ).toBeGreaterThanOrEqual(4.5);
    }
    // Read focus once per keypress rather than polling. `expect.poll` is the
    // wrong instrument here: a component that re-ran `firstBtn.focus()` on
    // every render (its effect depending on an inline `onCancel`) makes a poll
    // report "focus is contained" for an escape that a background re-render
    // happened to undo. Against such a build, polling passes every one
    // of these presses; a single immediate read fails on the first.
    const focusIsInDialog = () =>
      dialog.evaluate((node) => node.contains(document.activeElement));
    expect(await focusIsInDialog(), 'focus enters the dialog').toBe(true);

    // Measured on origin/main: Shift+Tab from the control focused on open lands
    // on the chat dock behind the dialog, and the third Tab lands on <body>.
    await page.keyboard.press('Shift+Tab');
    expect(await focusIsInDialog(), 'Shift+Tab stays inside').toBe(true);
    for (let press = 1; press <= 3; press += 1) {
      await page.keyboard.press('Tab');
      expect(await focusIsInDialog(), `Tab ${press} stays inside`).toBe(true);
    }

    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await expect(trigger).toBeFocused();
  });

  test('mobile browser Back dismisses New Project before its parent project', async ({
    page,
  }) => {
    await mockCoreApp(page);
    await page.goto(`/projects/${project.slug}`);
    await page.getByRole('button', { name: 'New Project' }).click();
    await page.setViewportSize({ width: 390, height: 844 });

    const dialog = page.getByRole('dialog', { name: 'New Project' });
    await expect(dialog).toBeVisible();
    const close = dialog.getByRole('button', { name: 'Close new project' });
    await expect
      .poll(async () => {
        const target = await close.boundingBox();
        return target ? Math.min(target.width, target.height) : 0;
      })
      .toBeGreaterThanOrEqual(44);
    await expect(page).toHaveURL(/\/projects\/new$/);

    await page.goBack();

    await expect(dialog).not.toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/projects/${project.slug}$`));
  });

  test('New Project primary action meets normal-text contrast in light and dark themes', async ({
    page,
  }) => {
    await mockCoreApp(page);
    await page.goto(`/projects/${project.slug}`);
    await page.getByRole('button', { name: 'New Project' }).click();
    const name = page.locator('#new-project-name');
    const close = page.getByRole('button', { name: 'Close new project' });
    await expect
      .poll(async () => (await name.boundingBox())?.width ?? 0)
      .toBeGreaterThan(300);
    await expect(close).toHaveCSS('width', '32px');
    await expect(close).toHaveCSS('height', '32px');
    await name.fill('Contrast proof');
    const create = page.getByRole('button', {
      name: 'Create project',
      exact: true,
    });

    // `.editor-btn` animates `color` and `background-color`, so a measurement
    // taken right after the `data-theme` flip reads the PREVIOUS theme's
    // button — and because `expect.poll` returns on its first *passing* read,
    // the light iteration settled for the dark button's ratio and never looked
    // again. Proven inert: injecting a light-theme-only regression that drops
    // the real ratio to 1.0 left this test green. Killing transitions makes
    // each iteration measure the theme it names.
    await page.addStyleTag({
      content: '*, *::before, *::after { transition: none !important; }',
    });

    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        document.documentElement.setAttribute('data-theme', value);
      }, theme);
      await expect
        .poll(() => contrastRatio(create))
        .toBeGreaterThanOrEqual(4.5);
    }
  });

  test('the message box placeholder meets normal-text contrast in light and dark themes', async ({
    page,
  }) => {
    // A placeholder is content, not inactive chrome, so WCAG 1.4.3 applies.
    await mockCoreApp(page);
    await page.goto('/');
    // Each iteration measures the theme it names, not a color on its way there.
    await page.addStyleTag({
      content: '*, *::before, *::after { transition: none !important; }',
    });
    const field = page
      .getByRole('form', { name: 'Start work' })
      .getByRole('textbox', { name: 'What would you like done?' });
    await expect(field).toBeVisible();
    await expect(field).toHaveValue('');
    await expect(field).toHaveAttribute('placeholder', /\S/);
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        document.documentElement.setAttribute('data-theme', value);
      }, theme);
      await expect
        .poll(() => contrastRatio(field, { pseudo: '::placeholder' }), {
          message: `placeholder contrast in the ${theme} theme`,
        })
        .toBeGreaterThanOrEqual(4.5);
    }
  });
});
