import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  HIT_TARGET_AUDIT,
  type HitTargetAudit,
} from '../../../tests/helpers/hit-target-audit';
import { fixtures } from './project-settings-fixtures';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
import {navigationStore} from './src-ui/src/contexts/navigation-store';
import {DialogHistoryHostBoundary} from './src-ui/src/components/DialogHistoryHost';
import {ProjectSettingsView} from './src-ui/src/views/ProjectSettingsView';
navigationStore.navigate('/projects/demo/settings');
createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>
    <NavigationProvider>
      <DialogHistoryHostBoundary>
        <main className="main-content" style={{height:'100dvh','--dock-bottom-clearance':'72px'}}>
          <div className="content-view">
            <button type="button" onClick={()=>navigationStore.navigate('/projects/demo')}>Overview</button>
            <ProjectSettingsView slug="demo"/>
          </div>
          <div data-testid="fixture-dock" style={{position:'fixed',inset:'auto 0 0',height:72,zIndex:9200}}>Inbox</div>
        </main>
      </DialogHistoryHostBoundary>
    </NavigationProvider>
  </QueryClientProvider>
);
`;

async function selectSection(page: Page, name: string) {
  const phone = (page.viewportSize()?.width ?? 1440) <= 768;
  await page.locator('.project-settings__editor--phone').waitFor({
    state: phone ? 'visible' : 'hidden',
  });
  const back = page.getByRole('link', { name: /^‹?\s*Settings$/ });
  if (phone && new URL(page.url()).searchParams.has('section')) {
    await back.click();
  }
  await page
    .getByRole('navigation', { name: 'Project settings sections' })
    .getByRole('link', { name: new RegExp(`^${name}( |$)`) })
    .click();
  await page
    .getByRole('heading', { name, exact: true, level: 2 })
    .first()
    .waitFor();
}

const phoneFixture = (settings: object) => `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
  import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
  import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
  import {navigationStore} from './src-ui/src/contexts/navigation-store';
  import {DialogHistoryHostBoundary} from './src-ui/src/components/DialogHistoryHost';
  import {ProjectSettingsView} from './src-ui/src/views/ProjectSettingsView';
  import './src-ui/src/views/project-page/ProjectFrame.css';
  window.settingsFixture = ${JSON.stringify(settings)};
  setClientCredentialResolver(() => ({
    origin: 'http://station.test',
    requestAuthority: {
      apiBase: 'http://station.test',
      authorityKey: 'fixture',
      isCurrent: () => true,
    },
  }));
  document.documentElement.style.setProperty('--dock-slot-size', '53px');
  navigationStore.navigate('/projects/demo/settings');
  createRoot(document.getElementById('root')).render(
    <QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>
      <NavigationProvider>
        <DialogHistoryHostBoundary>
          <div className="app"><div className="app__main">
            <main className="main-content"><div className="content-view">
              <div className="route-transition"><div className="project-frame">
                <div className="project-frame__bar">
                  <button type="button" style={{minHeight:44}} onClick={()=>navigationStore.navigate('/projects/demo')}>Overview</button>
                </div>
                <div className="project-frame__body"><ProjectSettingsView slug="demo"/></div>
              </div></div>
            </div></main>
            <div className="chat-dock chat-dock--bottom is-collapsed" data-testid="fixture-dock" style={{height:'var(--dock-bottom-clearance)'}}>
              <hr className="chat-dock__resize-handle"/>
              Inbox
            </div>
          </div></div>
        </DialogHistoryHostBoundary>
      </NavigationProvider>
    </QueryClientProvider>
  );
`;

/** Mounts Project settings in the phone shell, above a collapsed dock. */
async function openPhone(
  settings: object,
  viewport: { width: number; height: number },
  beforeNavigate?: (page: Page) => Promise<void>,
) {
  const phone = await scrollBrowserFixture(
    phoneFixture(settings),
    [fixtures],
    { viewport, isMobile: true, hasTouch: true, reducedMotion: 'reduce' },
    beforeNavigate,
  );
  phone.page.setDefaultTimeout(5000);
  const baseStyles = await phone.page.addStyleTag({
    content: [
      '../components/editor-controls.css',
      '../index.css',
      '../app-shell/route-transition.css',
    ]
      .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
      .join(''),
  });
  await baseStyles.evaluate((element) => document.head.prepend(element));
  return phone;
}

/** Runs one phone journey at 320px and 390px in both themes. */
async function onPhones(
  settings: object,
  journey: (page: Page, run: string) => Promise<void>,
  beforeNavigate?: (page: Page) => Promise<void>,
) {
  const { browser, page, errors } = await openPhone(
    settings,
    { width: 320, height: 640 },
    beforeNavigate,
  );
  try {
    for (const theme of ['dark', 'light']) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 640 });
        await journey(page, `${width}px ${theme}`);
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}

const fieldScroll = (page: Page) => page.locator('.project-settings__scroll');
const saveBar = (page: Page) => page.locator('.draft-save-bar');
const barButton = (page: Page, name: string) =>
  saveBar(page).getByRole('button', { name, exact: true });
const isFocused = (control: Locator) =>
  control.evaluate((element) => element === document.activeElement);

/** The largest text in the Compact density. */
const setLargeCompact = (page: Page, on: boolean) =>
  page.evaluate((large) => {
    const root = document.documentElement;
    if (large) {
      root.setAttribute('data-density', 'compact');
      root.style.setProperty('--st-font-scale', '1.25');
    } else {
      root.removeAttribute('data-density');
      root.style.removeProperty('--st-font-scale');
    }
  }, on);

type Edge = 'top' | 'bottom';

/** The focus outline's width and offset. */
const FOCUS_RING = 4;

/**
 * Each named edge of the control is inside its scroll area and above the band
 * the dock's grip takes, and a press just inside the edge lands on the control,
 * not on the save bar. Both edges by default: the whole control. `ring` is the
 * room its focus outline needs too. A failure prints the measurements.
 */
async function expectPressable(
  control: Locator,
  run: string,
  edges: Edge[] = ['top', 'bottom'],
  ring = 0,
) {
  await expect
    .poll(
      () =>
        control.evaluate(
          (element, [wanted, outline]) => {
            const field = element.getBoundingClientRect();
            const area = element.closest(
              '.project-settings__scroll, .section-navigation',
            );
            const port = area?.getBoundingClientRect();
            const topOf = (selector: string) =>
              document.querySelector(selector)?.getBoundingClientRect().top;
            const dockTop = topOf('[data-testid="fixture-dock"]')!;
            // NaN, which fails every check below, if the grip is not drawn.
            const gripTop =
              dockTop +
              Number.parseFloat(
                getComputedStyle(
                  document.querySelector('.chat-dock__resize-handle')!,
                  '::before',
                ).top,
              );
            const start = (port?.top ?? 0) + outline;
            const end = Math.min(
              (port?.bottom ?? dockTop) - outline,
              dockTop - outline,
              gripTop,
            );
            const measured = wanted.map((edge) => {
              const hit = document.elementFromPoint(
                field.left + field.width / 2,
                edge === 'top' ? field.top + 4 : field.bottom - 4,
              );
              return {
                edge,
                // Scroll offsets snap to whole pixels, field edges do not.
                outside:
                  edge === 'top' ? start - field.top : field.bottom - end,
                pressed: !!hit && element.contains(hit),
                hit: hit && `${hit.tagName}.${hit.getAttribute('class')}`,
              };
            });
            if (
              measured.every(({ outside, pressed }) => outside < 1 && pressed)
            )
              return null;
            return {
              measured,
              field: [field.top, field.bottom],
              scrollport: port && [port.top, port.bottom],
              scroll: area && [
                area.scrollTop,
                area.scrollHeight - area.clientHeight,
              ],
              barTop: topOf('.draft-save-bar'),
              dockTop,
              gripTop,
              viewport: [innerWidth, innerHeight],
            };
          },
          [edges, ring] as const,
        ),
      { message: run },
    )
    .toBeNull();
}

/** Wheels the fields until the control's edge meets the same edge of the port. */
async function wheelToEdge(
  page: Page,
  control: Locator,
  edge: Edge,
  run: string,
) {
  const { x, y, delta, target } = await control.evaluate((element, wanted) => {
    const area = element.closest('.project-settings__scroll')!;
    const port = area.getBoundingClientRect();
    const field = element.getBoundingClientRect();
    const distance =
      wanted === 'top'
        ? Math.floor(field.top - port.top)
        : Math.ceil(field.bottom - port.bottom);
    const max = area.scrollHeight - area.clientHeight;
    return {
      // The gutter: a wheel over a textarea could scroll its own text.
      x: port.left + 4,
      y: port.top + port.height / 2,
      delta: distance,
      target: Math.min(max, Math.max(0, area.scrollTop + distance)),
    };
  }, edge);
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, delta);
  await expect
    .poll(
      () =>
        fieldScroll(page).evaluate(
          (area, wanted) => Math.abs(area.scrollTop - wanted),
          target,
        ),
      { message: `${run}, scrolled ${delta}px to its ${edge}` },
    )
    .toBeLessThanOrEqual(1);
}

/** A field that fits is whole at either end; a taller one shows each end. */
async function expectBothEndsReachable(
  page: Page,
  control: Locator,
  run: string,
) {
  const fits = await control.evaluate(
    (element) =>
      element.getBoundingClientRect().height <=
      element.closest('.project-settings__scroll')!.clientHeight,
  );
  for (const edge of ['top', 'bottom'] as const) {
    await wheelToEdge(page, control, edge, run);
    await expectPressable(
      control,
      `${run}, at its ${edge}`,
      fits ? undefined : [edge],
    );
  }
}

/** The save bar ends the scroll area, sits on the dock and shares no target. */
async function expectSeparateSaveBar(page: Page, run: string) {
  const scroller = fieldScroll(page);
  const bar = (await saveBar(page).boundingBox())!;
  const dock = (await page.getByTestId('fixture-dock').boundingBox())!;
  const fields = (await scroller.boundingBox())!;
  expect(dock.height, run).toBeGreaterThanOrEqual(53);
  expect(fields.y + fields.height, run).toBeLessThanOrEqual(bar.y + 0.5);
  expect(bar.y + bar.height, run).toBeLessThanOrEqual(dock.y + 0.5);

  const discard = (await barButton(page, 'Discard').boundingBox())!;
  const save = (await barButton(page, 'Save').boundingBox())!;
  expect(Math.abs(discard.y - save.y), run).toBeLessThan(1);
  expect(discard.x + discard.width, run).toBeLessThanOrEqual(save.x);
  expect(
    Math.abs(bar.x + bar.width - 16 - (save.x + save.width)),
    run,
  ).toBeLessThanOrEqual(1);

  const audited = (text: string) => /Discard|Save|Retry|radio/.test(text);
  for (const position of [0, 0.5, 1]) {
    await scroller.evaluate((element, at) => {
      element.scrollTop = (element.scrollHeight - element.clientHeight) * at;
    }, position);
    const audit = (await page.evaluate(HIT_TARGET_AUDIT)) as HitTargetAudit;
    const at = `${run}, scrolled ${position}`;
    expect(
      audit.unreachableTargets.filter((target) => audited(target.anchor)),
      at,
    ).toEqual([]);
    expect(
      audit.smallTargets.filter((target) => audited(target.anchor)),
      at,
    ).toEqual([]);
    expect(
      audit.overlapPairs.filter(
        (pair) => audited(pair.firstAnchor) || audited(pair.secondAnchor),
      ),
      at,
    ).toEqual([]);
  }
}

test('long Project names wrap beside the phone section arrow and stay editable', async () => {
  await onPhones({}, async (page, run) => {
    await setLargeCompact(page, true);
    await selectSection(page, 'General');
    const name = page.getByRole('textbox', { name: 'Name *' });
    const draft = 'NorthwestOperations'.repeat(4);
    await name.fill(draft);
    await page.getByRole('link', { name: /^‹?\s*Settings$/ }).tap();

    const row = page.getByRole('link', {
      name: `General ${draft}`,
      exact: true,
    });
    await expect.poll(() => isFocused(row)).toBe(true);
    await expectPressable(row, run);
    const layout = await row.evaluate((link) => {
      const arrow = link.querySelector('svg')!.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(
        link.querySelector('.section-navigation__row-value')!,
      );
      const lines = [...text.getClientRects()];
      return {
        wrapped: lines.length > 1,
        clear: lines.every((line) => line.right <= arrow.left),
        visible:
          arrow.width > 0 && arrow.right <= link.getBoundingClientRect().right,
        overflow: link.scrollWidth - link.clientWidth,
      };
    });
    expect(layout, run).toEqual({
      wrapped: true,
      clear: true,
      visible: true,
      overflow: 0,
    });
    await row.tap();
    expect(await name.inputValue(), run).toBe(draft);
  });
}, 120_000);

test('phone Project settings restore the fields on Back and Forward but start a new selection at the top', async () => {
  const { browser, page, errors } = await openPhone(
    {},
    { width: 390, height: 640 },
  );
  try {
    await selectSection(page, 'General');
    const fields = fieldScroll(page);
    const heading = page.locator('#section-general');
    await expect.poll(() => isFocused(heading)).toBe(true);
    await expect
      .poll(() =>
        fields.evaluate(
          (element) => element.scrollHeight - element.clientHeight,
        ),
      )
      .toBeGreaterThanOrEqual(150);
    const position = () => fields.evaluate((element) => element.scrollTop);
    await fields.evaluate((element) => {
      element.scrollTop = 150;
    });
    expect(await position()).toBe(150);
    await page.goBack();
    await fields.waitFor({ state: 'detached' });
    await page.goForward();
    await expect.poll(position).toBe(150);

    // Activating the link must not scroll it into view before navigation.
    await page
      .getByRole('link', { name: /^‹?\s*Settings$/ })
      .dispatchEvent('click');
    await fields.waitFor({ state: 'detached' });
    await page.goBack();
    await expect.poll(position).toBe(150);
    await page.goForward();
    await fields.waitFor({ state: 'detached' });
    await selectSection(page, 'General');
    await expect.poll(() => isFocused(heading)).toBe(true);
    expect(await position()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('phone Memory scrolls the last note above the dock for pointer and keyboard actions', async () => {
  const { browser, page, errors } = await openPhone(
    {},
    { width: 390, height: 560 },
    async (browserPage) => {
      await browserPage.route(
        'http://station.test/api/projects/demo/memory',
        (route) =>
          route.fulfill({
            json: {
              success: true,
              data: {
                notes: ['First note', 'Second note', 'Third note'].map(
                  (title, index) => ({
                    id: String(index),
                    title,
                    updatedAt: '2026-11-17T00:00:00Z',
                    updatedBy: { kind: 'person', label: 'Project owner' },
                  }),
                ),
              },
            },
          }),
      );
    },
  );
  try {
    // Opening the list itself takes no focus.
    await page
      .getByRole('navigation', { name: 'Project settings sections' })
      .waitFor();
    expect(
      await page.evaluate(() => document.activeElement === document.body),
    ).toBe(true);
    await selectSection(page, 'Memory');
    const edit = page.getByRole('button', { name: 'Edit note: Third note' });
    const remove = page.getByRole('button', {
      name: 'Delete note: Third note',
    });
    await edit.waitFor();
    const pane = fieldScroll(page);
    const scrollTop = () => pane.evaluate((element) => element.scrollTop);
    await pane.hover();
    await page.mouse.wheel(0, 1000);
    await expect.poll(scrollTop).toBeGreaterThan(0);
    await expectPressable(edit, 'scrolled to the end');
    await expectPressable(remove, 'scrolled to the end');
    await page.mouse.wheel(0, -1000);
    await expect.poll(scrollTop).toBe(0);
    await page
      .getByRole('button', { name: 'Delete note: Second note' })
      .focus();
    for (const action of [edit, remove]) {
      await page.keyboard.press('Tab');
      expect(await isFocused(action)).toBe(true);
      await expectPressable(action, 'reached by Tab');
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('phone workspace choices are full targets by touch and keyboard, clear of the save bar', async () => {
  const setGit = (page: Page, git?: object) =>
    page.evaluate((value) => {
      Object.assign(window, { settingsFixture: { git: value } });
    }, git);
  await onPhones({}, async (page, run) => {
    await setGit(page);
    await selectSection(page, 'Workspace');
    const choices = page.getByRole('radiogroup', {
      name: 'How chats use the folder',
    });
    const inherit = choices.getByRole('radio', { name: /^Station default/ });
    const shared = choices.getByRole('radio', {
      name: 'Work in the folder',
      exact: true,
    });
    const worktree = choices.getByRole('radio', {
      name: 'A separate copy per chat',
      exact: true,
    });
    for (const choice of [inherit, shared, worktree]) {
      const box = (await choice.boundingBox())!;
      expect(box.width, run).toBeGreaterThanOrEqual(44);
      expect(box.height, run).toBeGreaterThanOrEqual(44);
    }
    expect(
      await worktree.evaluate(
        (element) =>
          document.getElementById(element.getAttribute('aria-describedby')!)
            ?.textContent,
      ),
    ).toBe('Each chat works on its own branch in a separate copy.');

    // A press at the far end of the last tile chooses it. The save bar that
    // then appears leaves the choice in view.
    await worktree.scrollIntoViewIfNeeded();
    const last = (await worktree.boundingBox())!;
    await page.touchscreen.tap(
      last.x + last.width - 8,
      last.y + last.height / 2,
    );
    expect(await worktree.isChecked(), run).toBe(true);
    await saveBar(page).waitFor();
    await expectPressable(worktree, run);

    await page.keyboard.press('ArrowUp');
    expect(await shared.isChecked(), run).toBe(true);
    expect(await isFocused(shared), run).toBe(true);
    await page.keyboard.press('ArrowDown');
    expect(await worktree.isChecked(), run).toBe(true);
    await expectPressable(worktree, run);
    expect(
      await worktree.evaluate((element) => {
        const style = getComputedStyle(element.closest('label')!);
        return (
          style.outlineStyle === 'solid' &&
          Number.parseFloat(style.outlineWidth) >= 2
        );
      }),
      run,
    ).toBe(true);
    await expectSeparateSaveBar(page, run);

    // Leaving a section returns to its link, so Tab goes on to the next
    // section, not to Discard.
    const sections = page.getByRole('navigation', {
      name: 'Project settings sections',
    });
    const link = (name: string) =>
      sections.getByRole('link', { name: new RegExp(`^${name}( |$)`) });
    const back = page.getByRole('link', { name: /^‹?\s*Settings$/ });
    // The frame around it is for the keyboard: a tap shows none.
    const framed = (control: Locator) =>
      control.evaluate((element) => element.matches(':focus-visible'));
    await back.tap();
    await expect.poll(() => isFocused(link('Workspace'))).toBe(true);
    expect(await framed(link('Workspace')), run).toBe(false);
    await page.keyboard.press('Tab');
    expect(await isFocused(link('Chat defaults')), run).toBe(true);

    // A link below the fold comes back into view, by the link and by history.
    const { width } = page.viewportSize()!;
    await page.setViewportSize({ width, height: 360 });
    for (const leave of [() => back.press('Enter'), () => page.goBack()]) {
      await link('Memory').press('Enter');
      const heading = page.locator('#section-memory-heading');
      await expect.poll(() => isFocused(heading)).toBe(true);
      await leave();
      await expect.poll(() => isFocused(link('Memory'))).toBe(true);
      expect(await framed(link('Memory')), run).toBe(true);
      expect(
        await sections.evaluate(
          (element) => element.closest('.section-navigation')!.scrollTop,
        ),
        run,
      ).toBeGreaterThan(0);
      await expectPressable(link('Memory'), run);
    }
    await page.setViewportSize({ width, height: 640 });

    await selectSection(page, 'Workspace');
    expect(await worktree.isChecked(), run).toBe(true);
    await barButton(page, 'Discard').tap();
    await saveBar(page).waitFor({ state: 'detached' });
    expect(await inherit.isChecked(), run).toBe(true);

    // Where no separate copy can be made the choice is off and says why.
    for (const [git, reason] of [
      [
        { isRepo: true, branch: 'HEAD', versionControl: 'jj' },
        'Separate copies don’t work with jj yet.',
      ],
      [{ isRepo: false }, 'Separate copies need a Git repository.'],
    ] as const) {
      await setGit(page, git);
      await selectSection(page, 'Workspace');
      await choices.getByText(reason, { exact: true }).waitFor();
      expect(await worktree.isDisabled(), run).toBe(true);
    }
    // Arrows skip it.
    await worktree.scrollIntoViewIfNeeded();
    const off = (await worktree.boundingBox())!;
    await page.touchscreen.tap(off.x + off.width / 2, off.y + off.height / 2);
    expect(await worktree.isChecked(), run).toBe(false);
    await inherit.focus();
    await page.keyboard.press('ArrowUp');
    expect(await shared.isChecked(), run).toBe(true);
    await barButton(page, 'Discard').tap();
    await saveBar(page).waitFor({ state: 'detached' });
  });
}, 120_000);

test('phone drafts and refused saves keep every field clear of the save bar', async () => {
  const setRefusal = (page: Page, refusal?: string) =>
    page.evaluate((value) => {
      Object.assign(window, { settingsFixture: { refusal: value } });
    }, refusal);
  const refusal =
    'Choose a unique project name. Another project on this Station already uses it, so rename that project or this one, then save again.';
  await onPhones({}, async (page, run) => {
    await selectSection(page, 'General');
    const goal = page.getByRole('textbox', { name: 'Goal', exact: true });
    const instructions = page.getByRole('textbox', {
      name: 'Instructions',
      exact: true,
    });
    const remove = page.getByRole('button', { name: 'Delete…', exact: true });
    const draft = `Ship at ${run}`;
    const { width } = page.viewportSize()!;

    await goal.fill(draft);
    await saveBar(page).waitFor();
    await expectPressable(goal, run);
    await goal.press('Tab');
    expect(await isFocused(instructions), run).toBe(true);
    await page.keyboard.type(`Check ${run}. `);
    expect(await instructions.inputValue(), run).toContain(`Check ${run}. `);
    await expectBothEndsReachable(page, instructions, run);
    await expectSeparateSaveBar(page, run);

    // The last field scrolls clear, and Tab goes on to Discard and Save.
    await remove.focus();
    await expectPressable(remove, run);
    await page.keyboard.press('Tab');
    expect(await isFocused(barButton(page, 'Discard')), run).toBe(true);
    await page.keyboard.press('Tab');
    expect(await isFocused(barButton(page, 'Save')), run).toBe(true);

    // A 360px screen less its 52px toolbar. An ordinary draft fits beside three
    // rows of fields, so Discard and Save need no scroll before a press.
    await setLargeCompact(page, true);
    await page.setViewportSize({ width, height: 308 });
    const large = `${run}, Compact 125%`;
    expect(
      await page
        .locator('.project-frame__body')
        .evaluate((body) => body.scrollHeight - body.clientHeight),
      large,
    ).toBe(0);
    expect(
      await fieldScroll(page).evaluate((element) => element.clientHeight),
      large,
    ).toBeGreaterThanOrEqual(132);
    await remove.focus();
    await expectPressable(remove, large, undefined, FOCUS_RING);
    for (const name of ['Discard', 'Save']) {
      const action = barButton(page, name);
      await expectPressable(action, `${large}, before focus`);
      await page.keyboard.press('Tab');
      expect(await isFocused(action), large).toBe(true);
      await expectPressable(action, large, undefined, FOCUS_RING);
    }

    // The character that makes Goal too long adds a hint to the bar. Goal stays
    // whole, with its ring, and the next character moves nothing.
    await page.setViewportSize({ width, height: 640 });
    await goal.fill('x'.repeat(200));
    await wheelToEdge(page, goal, 'bottom', large);
    const draftHeight = (await saveBar(page).boundingBox())!.height;
    await page.keyboard.type('x');
    await saveBar(page)
      .getByText('Shorten the goal to 200 characters.', { exact: true })
      .waitFor();
    expect((await saveBar(page).boundingBox())!.height, large).toBeGreaterThan(
      draftHeight + 1,
    );
    await expectPressable(goal, large, undefined, FOCUS_RING);
    const fieldsTop = () =>
      fieldScroll(page).evaluate((element) => element.scrollTop);
    const settled = await fieldsTop();
    await page.keyboard.type('x');
    expect(await goal.inputValue(), large).toHaveLength(202);
    expect(await fieldsTop(), large).toBe(settled);
    await goal.fill(draft);
    await setLargeCompact(page, false);

    // The section list keeps the draft and scrolls clear of the bar too.
    await page.getByRole('link', { name: /^‹?\s*Settings$/ }).click();
    const lastSection = page
      .getByRole('navigation', { name: 'Project settings sections' })
      .getByRole('link')
      .last();
    await lastSection.scrollIntoViewIfNeeded();
    await expectPressable(lastSection, run);
    await page.getByRole('button', { name: 'Overview', exact: true }).tap();
    await page
      .getByRole('dialog', { name: 'Unsaved Changes' })
      .getByRole('button', { name: 'Cancel' })
      .click();
    expect(new URL(page.url()).pathname).toBe('/projects/demo/settings');

    await selectSection(page, 'General');
    await setRefusal(page, refusal);
    await barButton(page, 'Save').tap();
    await saveBar(page).getByText('Not saved', { exact: true }).waitFor();
    expect(await goal.inputValue(), run).toBe(draft);
    await expectSeparateSaveBar(page, run);
    await remove.scrollIntoViewIfNeeded();
    await expectPressable(remove, run);

    // About what a keyboard leaves, with the bar at its tallest: a field keeps
    // room to work in, and Save still comes whole into view.
    await page.setViewportSize({ width, height: 360 });
    const short = `${run}, 360px high`;
    await goal.focus();
    await expectPressable(goal, short);
    expect(
      await fieldScroll(page).evaluate((element) => element.clientHeight),
      short,
    ).toBeGreaterThanOrEqual(132);
    await expectBothEndsReachable(page, instructions, short);
    await barButton(page, 'Save').focus();
    await expectPressable(barButton(page, 'Save'), short);
    const reason = saveBar(page).getByText(refusal, { exact: true });
    const refused = (await saveBar(page).boundingBox())!;
    await page.mouse.move(refused.x + 4, refused.y + 4);
    await page.mouse.wheel(0, 400);
    await expectPressable(reason, short);

    // With larger text and the toolbar's height gone the refused bar cannot fit.
    // The keyboard still brings each of its actions clear of the dock's grip.
    await setLargeCompact(page, true);
    await page.setViewportSize({ width, height: 308 });
    await remove.focus();
    for (const name of ['Retry', 'Discard', 'Save']) {
      await page.keyboard.press('Tab');
      expect(await isFocused(barButton(page, name)), large).toBe(true);
      await expectPressable(
        barButton(page, name),
        `${large}, refused`,
        undefined,
        FOCUS_RING,
      );
    }
    await setLargeCompact(page, false);
    await page.setViewportSize({ width, height: 640 });

    await setRefusal(page);
    await barButton(page, 'Retry').tap();
    await saveBar(page).getByText('Saved', { exact: true }).waitFor();
    expect(await goal.inputValue(), run).toBe(draft);

    // A new edit while the bar still says Saved: Discard and Save make it
    // taller, over the spot where Goal ends.
    await wheelToEdge(page, goal, 'bottom', run);
    const barHeight = async () => (await saveBar(page).boundingBox())!.height;
    const savedHeight = await barHeight();
    expect(await saveBar(page).textContent(), run).toBe('Saved');
    await goal.fill(`${draft} again`);
    await barButton(page, 'Save').waitFor();
    expect(await barHeight(), run).toBeGreaterThan(savedHeight + 1);
    await expectPressable(goal, `${run}, edited after Saved`);

    // Leaves Saved showing, so the next size and theme start their draft there.
    await barButton(page, 'Save').tap();
    await saveBar(page).getByText('Saved', { exact: true }).waitFor();
  });
}, 120_000);

test('a partly saved phone draft keeps the review comments switch clear of Retry', async () => {
  const stored = { fixFailingChecks: false, addressReviewComments: false };
  let refuse = true;
  await onPhones(
    { pullRequestFeedback: true },
    async (page, run) => {
      refuse = true;
      await selectSection(page, 'Pull requests');
      const comments = page.getByRole('switch', {
        name: 'Address review comments automatically',
      });
      await comments.waitFor();
      const chosen = String(!stored.addressReviewComments);
      await page
        .getByRole('switch', { name: 'Watch Task pull requests' })
        .tap();
      await comments.tap();
      await barButton(page, 'Save').tap();
      const notice = page.getByText(
        'Some settings were saved. Unsaved changes are kept here until you retry.',
      );
      await notice.waitFor();
      await barButton(page, 'Retry').waitFor();
      expect(await comments.getAttribute('aria-checked'), run).toBe(chosen);
      await expectSeparateSaveBar(page, run);
      await comments.scrollIntoViewIfNeeded();
      await expectPressable(comments, run);

      refuse = false;
      await barButton(page, 'Retry').tap();
      await saveBar(page).getByText('Saved', { exact: true }).waitFor();
      await notice.waitFor({ state: 'detached' });
      expect(String(stored.addressReviewComments), run).toBe(chosen);
    },
    async (page) => {
      await page.route(
        'http://station.test/api/pull-request-feedback/projects/demo/defaults',
        (route) => {
          if (route.request().method() === 'PUT') {
            if (refuse)
              return route.fulfill({
                status: 400,
                json: {
                  success: false,
                  persisted: false,
                  error: 'Agent feedback is busy.',
                },
              });
            Object.assign(stored, route.request().postDataJSON().settings);
          }
          return route.fulfill({
            json: {
              success: true,
              data: {
                projectSlug: 'demo',
                settings: stored,
                canChange: true,
                stillOn: 0,
              },
            },
          });
        },
      );
    },
  );
}, 120_000);

test('project settings remain usable above the dock at phone and desktop widths in both themes', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture, [
    fixtures,
  ]);
  page.setDefaultTimeout(5000);
  try {
    const baseStyles = await page.addStyleTag({
      content:
        resolveCssImports(
          resolve(import.meta.dirname, '../components/editor-controls.css'),
        ) + resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    await baseStyles.evaluate((element) => document.head.prepend(element));
    await page.addStyleTag({
      content:
        'html,body,#root{height:100%;margin:0;overflow:hidden}*,*::before,*::after{box-sizing:border-box}',
    });
    const out = resolve('.kontourai/project-settings-audit');
    mkdirSync(out, { recursive: true });
    for (const theme of ['dark', 'light']) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await selectSection(page, 'Workspace');
        await page.getByTestId('project-checkout-stale').waitFor();
        const folder = page.getByRole('textbox', { name: 'Folder' });
        expect(await folder.inputValue()).toMatch(/projects\/station$/);
        if (width > 768) {
          const settings = page.getByRole('navigation', {
            name: 'Project settings sections',
          });
          expect(
            await settings.locator('[aria-current="location"]').count(),
          ).toBe(1);
          expect(
            await settings
              .getByRole('link', { name: 'Workspace' })
              .getAttribute('aria-current'),
          ).toBe('location');
        }
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);

        await selectSection(page, 'General');
        const name = page.getByRole('textbox', { name: 'Name *' });
        const save = page.getByRole('button', { name: 'Save', exact: true });
        expect(await save.isVisible()).toBe(false);
        const originalName = await name.inputValue();
        await name.fill(
          originalName === 'Updated project'
            ? 'Demo project'
            : 'Updated project',
        );
        const draftName = await name.inputValue();
        await save.waitFor();
        const icon = await page
          .getByRole('button', { name: 'Choose project icon' })
          .boundingBox();
        expect(icon!.width).toBeGreaterThanOrEqual(44);
        expect(icon!.height).toBeGreaterThanOrEqual(44);

        await selectSection(page, 'Chat defaults');
        expect(await name.isVisible()).toBe(false);
        expect(await save.isVisible()).toBe(true);
        await page
          .getByRole('button', { name: 'Overview', exact: true })
          .click();
        await page
          .getByRole('dialog', { name: 'Unsaved Changes' })
          .getByRole('button', { name: 'Cancel' })
          .click();
        expect(new URL(page.url()).pathname).toBe('/projects/demo/settings');
        expect(await save.isVisible()).toBe(true);

        for (const label of ['Agent', 'Approvals']) {
          const choice = page.getByRole('combobox', {
            name: label,
            exact: true,
          });
          await page
            .locator('label')
            .filter({ hasText: new RegExp(`^${label}$`) })
            .click();
          expect(
            await choice.evaluate(
              (element) => document.activeElement === element,
            ),
          ).toBe(true);
          await choice.evaluate((element) =>
            element.scrollIntoView({ block: 'center' }),
          );
          const measure = () =>
            choice.evaluate((element) => {
              const box = element.getBoundingClientRect();
              const chevron =
                element.nextElementSibling?.getBoundingClientRect();
              if (!chevron) throw new Error('Expected an inset chevron');
              return {
                appearance: getComputedStyle(element).appearance,
                start: chevron.left - box.left,
                end: box.right - chevron.right,
                width: chevron.width,
                hits44: [-21, 21].every(
                  (offset) =>
                    document.elementFromPoint(
                      box.x + box.width / 2,
                      box.y + box.height / 2 + offset,
                    ) === element,
                ),
              };
            });
          const ltr = await measure();
          expect(ltr.appearance).toBe('none');
          expect(ltr.end).toBeGreaterThan(8);
          expect(ltr.width).toBeGreaterThan(8);
          if (width <= 768) expect(ltr.hits44).toBe(true);
          await page.evaluate(() => {
            document.documentElement.dir = 'rtl';
          });
          expect((await measure()).start).toBeCloseTo(ltr.end, 0);
          await page.evaluate(() => {
            document.documentElement.dir = '';
          });
        }
        await page.screenshot({
          path: `${out}/chat-defaults-${width}-${theme}.png`,
        });
        await save.press('Enter');
        await page.getByText('Saved', { exact: true }).waitFor();
        await save.waitFor({ state: 'hidden' });

        await selectSection(page, 'General');
        expect(await name.inputValue()).toBe(draftName);
        const remove = page.getByRole('button', {
          name: 'Delete…',
          exact: true,
        });
        await remove.scrollIntoViewIfNeeded();
        await remove.click();
        const confirmation = page.getByRole('alertdialog', {
          name: /^Delete “/,
        });
        await confirmation.waitFor();
        const narrow = width !== 390;
        await page.setViewportSize({ width: narrow ? 390 : 1440, height: 900 });
        await page.locator('.project-settings__editor--phone').waitFor({
          state: narrow ? 'visible' : 'hidden',
        });
        const cancel = confirmation.getByRole('button', {
          name: 'Cancel',
          exact: true,
        });
        expect(
          await cancel.evaluate((button) => button === document.activeElement),
        ).toBe(true);
        if (theme === 'light') await page.keyboard.press('Escape');
        else await cancel.click();
        await confirmation.waitFor({ state: 'detached' });
        await expect
          .poll(() =>
            remove.evaluate((button) => {
              const rect = button.getBoundingClientRect();
              return (
                document.activeElement === button &&
                button.contains(
                  document.elementFromPoint(
                    rect.x + rect.width / 2,
                    rect.y + rect.height / 2,
                  ),
                )
              );
            }),
          )
          .toBe(true);
        expect(
          await page.locator('html').getAttribute('data-deleted-project'),
        ).toBeNull();
      }
    }
    expect(errors).toEqual([]);
  } catch (error) {
    await page.screenshot({
      path: resolve('.kontourai/project-settings-audit/failure.png'),
    });
    throw error;
  } finally {
    await browser.close();
  }
}, 60000);

test('account conflict recovery is legible at phone and desktop widths in both themes', async () => {
  const accountFixture = `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { AccountIdentityConflict } from './src-ui/src/components/AccountIdentityConflict';
    createRoot(document.getElementById('root')).render(<main style={{padding:'24px'}}><AccountIdentityConflict apiBase="http://station.test" onRecovered={()=>{}} /></main>);
  `;
  const accountMocks: Plugin = {
    name: 'account-conflict-fixture',
    setup(builder) {
      builder.onResolve(
        {
          filter: /^@kontourai\/station-sdk\/(account-authentication|client)$/,
        },
        (args) => ({ path: args.path, namespace: 'account-fixture' }),
      );
      builder.onLoad(
        { filter: /.*/, namespace: 'account-fixture' },
        (args) => ({
          loader: 'js',
          contents: args.path.endsWith('/client')
            ? 'export class StationHttpError extends Error {}; export const envelopeReasons = () => [];'
            : 'export async function runAccountOperation() {}; export async function getAccountSession() { return null; }',
        }),
      );
    },
  };
  const { browser, page, errors } = await scrollBrowserFixture(accountFixture, [
    accountMocks,
  ]);
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    const out = resolve('.kontourai/account-conflict-visual');
    mkdirSync(out, { recursive: true });
    for (const theme of ['dark', 'light']) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        const button = page.getByRole('button', {
          name: 'Sign out on this device',
        });
        await button.evaluate(async (element) => {
          await Promise.all(
            element
              .getAnimations()
              .map((animation) => animation.finished.catch(() => undefined)),
          );
        });
        expect(await button.isVisible()).toBe(true);
        expect(
          await page.getByText('An account is signed in here').isVisible(),
        ).toBe(true);
        await page.screenshot({ path: `${out}/${theme}-${width}.png` });
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('invitation setup and its created link remain usable at both widths and themes', async () => {
  const invitationFixture = `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {humanPrincipal} from '@kontourai/station-contracts/principal';
    import {PROJECT_MEMBER_ROLES,PROJECT_MEMBERSHIP_VERSION} from '@kontourai/station-contracts/project-membership';
    import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
    import {AccessSection} from './src-ui/src/views/project-settings/AccessSection';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
    const owner=humanPrincipal('deployment','owner','Station owner');
    const at=new Date().toISOString();
    const invitation={id:'invite-one',recipientEmail:null,role:'viewer',actions:['view'],invitedBy:owner,status:'pending',expiresAt:new Date(Date.now()+7*86400_000).toISOString(),createdAt:at};
    const view={version:PROJECT_MEMBERSHIP_VERSION,actingPrincipal:owner,invitationOrigin:'http://127.0.0.1:45678',scope:{stationId:'station-one',localProjectId:'one',localProjectSlug:'example',portableProjectId:'prj_one'},members:[{principal:owner,role:'owner',actions:PROJECT_MEMBER_ROLES.owner,status:'active',revision:1,grantedBy:owner,updatedAt:at}],invitations:[]};
    setClientCredentialResolver(()=>({origin:'http://station.test',requestAuthority:{apiBase:'http://station.test',authorityKey:'fixture',isCurrent:()=>true}}));
    window.fetch=async(input,init)=>{
      const path=new URL(String(input),'http://station.test').pathname;
      if(path==='/api/feature-previews') return Response.json({success:true,data:[{id:'project-sharing-setting',enabled:true}]});
      if(path==='/api/projects/example/access') return Response.json({success:true,data:view});
      if(path==='/api/projects/example/access/invitations' && init?.method==='POST') {
        const requested=JSON.parse(init.body);
        const created={...invitation,recipientEmail:requested.email,role:requested.role,actions:PROJECT_MEMBER_ROLES[requested.role],expiresAt:requested.expiresAt};
        view.invitations.push(created);
        return Response.json({success:true,data:{token:'k'.repeat(43),invitation:created}});
      }
      throw new Error('Unexpected invitation fixture request: '+path);
    };
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><NavigationProvider><main style={{width:'100%',maxWidth:'1000px',boxSizing:'border-box',margin:'auto',padding:'16px'}}><AccessSection slug="example" projectId="one"/></main></NavigationProvider></QueryClientProvider>);
  `;
  const authorityFixture: Plugin = {
    name: 'invitation-authority-fixture',
    setup(builder) {
      builder.onResolve({ filter: /ApiBaseContext$/ }, () => ({
        path: 'ApiBaseContext',
        namespace: 'invitation-authority',
      }));
      builder.onLoad(
        { filter: /.*/, namespace: 'invitation-authority' },
        () => ({
          loader: 'js',
          contents:
            "export const useHostRequestAuthorityScope=()=>({apiBase:'http://station.test',authorityKey:'fixture',isCurrent:()=>true});",
        }),
      );
    },
  };
  const { browser, page, errors } = await scrollBrowserFixture(
    invitationFixture,
    [authorityFixture],
  );
  try {
    const baseStyles = await page.addStyleTag({
      content:
        resolveCssImports(
          resolve(import.meta.dirname, '../components/editor-controls.css'),
        ) + resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    await baseStyles.evaluate((element) => document.head.prepend(element));
    const out = resolve('.kontourai/invitation-journey-audit');
    mkdirSync(out, { recursive: true });
    page.setDefaultTimeout(5000);
    const create = page.getByRole('button', { name: 'Create link' });
    const checkSteps = async (width: number) => {
      const steps = page
        .getByRole('list', { name: 'Invitation steps' })
        .getByRole('listitem');
      const rows = await steps.evaluateAll((items) =>
        items.map((item) => Math.round(item.getBoundingClientRect().top)),
      );
      expect(rows).toHaveLength(3);
      expect(new Set(rows).size).toBe(width === 390 ? 3 : 1);
    };
    try {
      await create.waitFor();
      expect(await page.getByText('No invitations yet.').isVisible()).toBe(
        true,
      );
      for (const theme of ['dark', 'light']) {
        await page.evaluate(
          (value) => document.documentElement.setAttribute('data-theme', value),
          theme,
        );
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: 900 });
          await checkSteps(width);
          const box = await create.boundingBox();
          expect(box!.height).toBeGreaterThanOrEqual(44);
          const gap = await create.evaluate(
            (button) =>
              button.parentElement!.getBoundingClientRect().right -
              button.getBoundingClientRect().right,
          );
          expect(Math.abs(gap)).toBeLessThanOrEqual(1);
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          ).toBe(true);
          await page.screenshot({
            path: `${out}/before-${width}-${theme}.png`,
            fullPage: true,
            animations: 'disabled',
          });
        }
      }
      await create.press('Enter');
      await page
        .getByRole('region', { name: 'Share this invitation' })
        .waitFor();
    } catch (cause) {
      await page.screenshot({
        path: `${out}/render-failed.png`,
        fullPage: true,
      });
      throw new Error(
        `Invitation fixture did not reach creation: ${JSON.stringify(errors)}; ${await page.locator('body').textContent()}`,
        { cause },
      );
    }
    await page.getByRole('button', { name: 'Cancel invitation' }).waitFor();
    expect(await create.count()).toBe(0);
    expect(
      await page
        .getByRole('button', { name: 'Copy link' })
        .evaluate((node) => node === document.activeElement),
    ).toBe(true);
    for (const theme of ['dark', 'light']) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await checkSteps(width);
        expect(await page.getByText('This computer only').isVisible()).toBe(
          true,
        );
        expect(
          (await page
            .getByRole('button', { name: 'Invite another' })
            .boundingBox())!.height,
        ).toBeGreaterThanOrEqual(44);
        for (const name of [
          'Copy link',
          'Browser requests',
          'Cancel invitation',
        ]) {
          const action = page.getByRole('button', { name, exact: true });
          const geometry = await action.evaluate(async (button) => {
            await Promise.all(
              button.getAnimations().map((animation) => animation.finished),
            );
            const parent = button.parentElement!;
            const box = button.getBoundingClientRect();
            const style = getComputedStyle(parent);
            const right =
              parent.getBoundingClientRect().right -
              Number.parseFloat(style.paddingRight) -
              Number.parseFloat(style.borderRightWidth);
            return {
              gap: Math.abs(right - box.right),
              height: box.height,
              width: box.width,
            };
          });
          expect(geometry.gap, name).toBeLessThanOrEqual(1);
          expect(geometry.height, name).toBeGreaterThanOrEqual(44);
          expect(geometry.width, name).toBeLessThan(200);
        }
        const setup = page.getByRole('button', { name: 'Sharing setup' });
        expect(await setup.isEnabled()).toBe(true);
        expect((await setup.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        expect(
          await page.getByRole('button', { name: 'Feature previews' }).count(),
        ).toBe(0);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        await page.screenshot({
          path: `${out}/${width}-${theme}.png`,
          fullPage: true,
          animations: 'disabled',
        });
      }
    }
    await page
      .locator('summary')
      .filter({ hasText: 'Invitation link' })
      .click();
    expect(
      await page.getByRole('textbox', { name: 'Invitation link' }).inputValue(),
    ).toMatch(/account\/join#invitation=/);
    await page.getByRole('button', { name: 'Invite another' }).press('Enter');
    expect(
      await page
        .getByRole('heading', { name: 'Invite a person' })
        .evaluate((node) => node === document.activeElement),
    ).toBe(true);
    expect(await create.isEnabled()).toBe(true);
    expect(
      await page.getByRole('textbox', { name: 'Invitation link' }).count(),
    ).toBe(0);
    await page
      .getByRole('button', { name: 'Browser requests', exact: true })
      .click();
    expect(new URL(page.url()).pathname).toBe('/inbox');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('the question before a removal names the open links and keeps its answers in reach', async () => {
  const revokeFixture = `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {humanPrincipal} from '@kontourai/station-contracts/principal';
    import {PROJECT_MEMBER_ROLES,PROJECT_MEMBERSHIP_VERSION} from '@kontourai/station-contracts/project-membership';
    import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
    import {AccessPanelView} from './src-ui/src/views/project-settings/AccessPanelView';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    const owner=humanPrincipal('deployment','owner','Tom Berger');
    const maya=humanPrincipal('deployment','maya','Maya Lindqvist');
    const at='2026-12-24T09:00:00.000Z';
    const person=(principal,role)=>({principal,role,actions:PROJECT_MEMBER_ROLES[role],status:'active',revision:1,grantedBy:owner,updatedAt:at});
    const invitation=(id,role,recipientEmail,invitedBy,expiresAt)=>({id,recipientEmail,role,actions:PROJECT_MEMBER_ROLES[role],invitedBy,status:'pending',expiresAt,createdAt:at});
    const view={version:PROJECT_MEMBERSHIP_VERSION,actingPrincipal:owner,invitationOrigin:'http://127.0.0.1:45678',scope:{stationId:'station-one',localProjectId:'one',localProjectSlug:'atlas',portableProjectId:'prj_one'},members:[person(owner,'owner'),person(maya,'admin')],invitations:[
      invitation('open','contributor',null,owner,'2026-12-30T09:00:00.000Z'),
      invitation('theirs','viewer','jonas.friedrich@example.test',maya,'2026-12-28T16:30:00.000Z'),
      invitation('other','viewer','ada@example.test',owner,'2026-12-29T09:00:00.000Z'),
    ]};
    window.sentCommands=[];
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient()}><NavigationProvider><main style={{width:'100%',maxWidth:'1000px',boxSizing:'border-box',margin:'auto',padding:'16px'}}><AccessPanelView view={view} busy={false} apply={async(command)=>{window.sentCommands.push(command);return {kind:'changed'};}}/></main></NavigationProvider></QueryClientProvider>);
  `;
  const { browser, page, errors } = await scrollBrowserFixture(revokeFixture);
  try {
    const baseStyles = await page.addStyleTag({
      content:
        resolveCssImports(
          resolve(import.meta.dirname, '../components/editor-controls.css'),
        ) + resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    await baseStyles.evaluate((element) => document.head.prepend(element));
    const out = resolve('.kontourai/revoke-question');
    mkdirSync(out, { recursive: true });
    page.setDefaultTimeout(5000);
    for (const [width, height] of [
      [390, 844],
      [1440, 900],
    ] as const) {
      await page.setViewportSize({ width, height });
      for (const theme of ['dark', 'light']) {
        await page.evaluate(
          (value) => document.documentElement.setAttribute('data-theme', value),
          theme,
        );
        await page.getByRole('button', { name: 'Revoke access' }).click();
        const question = page.getByRole('dialog', {
          name: 'Revoke Maya Lindqvist’s access?',
        });
        await question.waitFor();
        expect(await question.getByRole('listitem').count()).toBe(2);
        await page.screenshot({
          path: `${out}/${width}-${theme}.png`,
          animations: 'disabled',
        });
        const checkbox = question.getByRole('checkbox', {
          name: 'Cancel these links too',
        });
        expect(await checkbox.isChecked()).toBe(true);
        const bounds = async (control: Locator, name: string) => {
          const box = (await control.boundingBox())!;
          expect(box.x, name).toBeGreaterThanOrEqual(0);
          expect(box.y, name).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width, name).toBeLessThanOrEqual(width);
          expect(box.y + box.height, name).toBeLessThanOrEqual(height);
          if (width === 390)
            expect(box.height, name).toBeGreaterThanOrEqual(44);
          return box;
        };
        const choice = await bounds(checkbox, 'Cancel open links');
        const button = async (name: string) => {
          const box = await bounds(
            question.getByRole('button', { name, exact: true }),
            name,
          );
          expect(box.height, name).toBeLessThanOrEqual(44);
          expect(choice.y + choice.height).toBeLessThanOrEqual(box.y);
          return box;
        };
        const keep = await button('Keep access');
        const revoke = await button('Revoke access');
        expect(keep.y).toBe(revoke.y);
        expect(keep.x + keep.width).toBeLessThanOrEqual(revoke.x);
        await checkbox.uncheck();
        expect(await checkbox.isChecked()).toBe(false);
        await question.getByRole('button', { name: 'Keep access' }).click();
        await question.waitFor({ state: 'detached' });
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('Views settings: closing the app picker returns focus to its opener', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture, [
    fixtures,
  ]);
  page.setDefaultTimeout(5000);
  try {
    const baseStyles = await page.addStyleTag({
      content:
        resolveCssImports(
          resolve(import.meta.dirname, '../components/editor-controls.css'),
        ) + resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    await baseStyles.evaluate((element) => document.head.prepend(element));
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await selectSection(page, 'Views');
      const opener = page.getByRole('button', { name: 'Add one of your apps' });
      await opener.focus();
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog', { name: 'Add one of your apps' });
      await dialog.waitFor();
      for (const close of ['Escape', 'button']) {
        if (close === 'Escape') await page.keyboard.press('Escape');
        else await dialog.getByRole('button', { name: 'Close views' }).click();
        await dialog.waitFor({ state: 'detached' });
        await expect
          .poll(() =>
            opener.evaluate((element) => element === document.activeElement),
          )
          .toBe(true);
        // The settings section re-focuses its own heading when history moves;
        // a dialog closing is not a section change, so focus stays on the opener.
        expect(
          await page.evaluate(() => {
            const el = document.activeElement;
            return `${el?.tagName}:${el?.id || el?.textContent?.trim().slice(0, 30)}`;
          }),
          `${width}px, closed by ${close}`,
        ).toBe('BUTTON:Add one of your apps');
        await opener.focus();
        await page.keyboard.press('Enter');
        await dialog.waitFor();
      }
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
