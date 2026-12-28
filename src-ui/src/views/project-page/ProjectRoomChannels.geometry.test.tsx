/**
 * @vitest-environment jsdom
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ProjectRoomChannel } from '@kontourai/station-contracts/project-room';
import { chromium } from '@playwright/test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../../tests/helpers/css-cascade-fixture';
import { MIN_TOUCH_TARGET_PX } from '../../../../tests/helpers/touch-target';
import {
  ProjectRoomChannelHeader,
  type ProjectRoomChannels,
} from './ProjectRoomChannels';

/**
 * Valid long names that share a prefix must stay distinguishable on a phone.
 * Clipping is a layout outcome of the real cascade, so it is measured in
 * Chromium against index.css plus the Room and channel stylesheets.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../../');
const VIEWPORT = { width: 390, height: 844 };
const q3 = 'launch-review-for-the-mobile-checkout-flow-q3';
const q4 = 'launch-review-for-the-mobile-checkout-flow-q4';
const longest =
  'quarterly-planning-review-for-the-mobile-web-checkout-and-payments-flow-q4-2026';
const channels: ProjectRoomChannel[] = [
  {
    channelId: '11111111-1111-4111-8111-111111111111',
    name: 'general',
    isDefault: true,
  },
  {
    channelId: '22222222-2222-4222-8222-222222222222',
    name: q3,
    isDefault: false,
  },
  {
    channelId: '33333333-3333-4333-8333-333333333333',
    name: q4,
    isDefault: false,
  },
  {
    channelId: '44444444-4444-4444-8444-444444444444',
    name: longest,
    isDefault: false,
  },
];
const hook = {
  list: { data: channels, isError: false, refetch: async () => undefined },
  unsupported: false,
  projectMissing: false,
  create: { isPending: false },
  update: { isPending: false, isError: false },
} as unknown as ProjectRoomChannels;

function markup(
  current: ProjectRoomChannel,
  openSwitcher: boolean,
  canEdit = false,
) {
  render(
    <section className="project-room project-room--full">
      <header className="project-room__header">
        <div className="project-room__title">
          <ProjectRoomChannelHeader
            channels={hook}
            current={current}
            canEdit={canEdit}
            guards={
              canEdit
                ? { expectedProjectId: 'project', expectedActorId: 'maya' }
                : undefined
            }
            onSelect={() => {}}
          />
        </div>
      </header>
    </section>,
  );
  if (openSwitcher)
    fireEvent.click(screen.getByRole('button', { name: /switch channel/ }));
  // The switcher portals to `document.body`.
  return document.body.innerHTML;
}

/** The shared Button's own sheet, for the small size the room's header uses. */
const BUTTON_CSS = resolveCssImports(
  resolve(REPO_ROOT, 'packages/sdk/src/components/ActionControl.css'),
);
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);
afterEach(cleanup);

describe.skipIf(!chromiumAvailable)(
  'channel names stay distinguishable at phone width (real cascade)',
  () => {
    let browser: Awaited<ReturnType<typeof chromium.launch>>;
    beforeAll(async () => {
      browser = await chromium.launch();
    });
    afterAll(async () => {
      await browser?.close();
    });
    const css = () => {
      const composed = [
        resolveCssImports(resolve(HERE, '../../index.css')),
        resolveCssImports(resolve(HERE, './ProjectRoom.css')),
        resolveCssImports(resolve(HERE, './ProjectRoomChannels.css')),
        resolveCssImports(
          resolve(HERE, '../../components/ActionOverflowMenu.css'),
        ),
      ].join('\n');
      assertNoImportsSurvive(composed);
      return composed;
    };
    async function measure(body: string, selector: string) {
      const page = await browser.newPage({ viewport: VIEWPORT });
      try {
        await page.setContent(`<!doctype html><html><head>
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style>${css()}</style></head>
<body style="margin:0;padding:0 16px">${body}</body></html>`);
        return await page.$$eval(
          selector,
          (elements, matched) =>
            elements.map((element) => {
              const el = element as HTMLElement;
              return {
                // The decorative # is aria-hidden; compare the name itself.
                text: el.textContent?.replace(/^#/, ''),
                clipped:
                  el.scrollWidth > el.clientWidth + 1 ||
                  el.scrollHeight > el.clientHeight + 1,
                selector: matched,
              };
            }),
          selector,
        );
      } finally {
        await page.close();
      }
    }

    test.each([390, 1440])(
      'the channel name and its settings menu never share a touch target at %ipx',
      async (width) => {
        const body = markup(channels[0], false, true);
        const page = await browser.newPage({
          viewport: { width, height: 900 },
        });
        try {
          await page.setContent(`<!doctype html><html><head>
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style>${css()}</style></head>
<body style="margin:0;padding:0 16px">${body}</body></html>`);
          // A control's touch area: its box, grown by a centred ::after hit
          // expander (control-recipes.css), as the gallery's audit measures it.
          const hitArea = (name: RegExp) =>
            page.getByRole('button', { name }).evaluate((el) => {
              const box = el.getBoundingClientRect();
              const after = getComputedStyle(el, '::after');
              const grow = (size: string, own: number) =>
                after.content !== 'none' && after.position === 'absolute'
                  ? Math.max(own, Number.parseFloat(size) || 0)
                  : own;
              const width = grow(after.width, box.width);
              const height = grow(after.height, box.height);
              const x = box.left + box.width / 2 - width / 2;
              return { left: x, right: x + width, height };
            });
          const trigger = await hitArea(/switch channel/);
          const settings = await hitArea(/^Channel settings$/);
          expect(
            settings.left - trigger.right,
            'gap between the name and settings touch areas',
          ).toBeGreaterThanOrEqual(0);
          expect(trigger.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
          expect(settings.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
        } finally {
          await page.close();
        }
      },
    );

    test('the header shows the whole of a long name that shares a prefix', async () => {
      const names = await measure(
        markup(channels[2], false),
        '.room-channel__label',
      );
      expect(names).toEqual([
        { text: q4, clipped: false, selector: '.room-channel__label' },
      ]);
    });

    test.each([570, 516, 372, 252])(
      'a room %ipx wide keeps the channel name beside people and views',
      async (width) => {
        // ProjectRoom's own header: the title, who is here, the two views and
        // Open room. 570px is the room in an 834px window; the narrower ones
        // are a room beside a docked chat.
        const title = markup(channels[0], false, true).match(
          /<div class="project-room__title">[\s\S]*?<\/header>/,
        );
        expect(title).not.toBeNull();
        const body = `<section class="project-room"><header class="project-room__header">${title?.[0].replace('</header>', '')}
          <div class="project-room__presence"><span class="project-room__faces"><i style="display:block;width:20px;height:20px"></i><i style="display:block;width:20px;height:20px"></i></span><span class="project-room__names">A person with a long name, another person</span></div>
          <nav class="project-room__tabs"><button class="button" style="width:94px">Conversation</button><button class="button" style="width:53px">Notes</button></nav>
          <button class="button" style="width:83px">Open room</button></header></section>`;
        const page = await browser.newPage({
          viewport: { width, height: 700 },
        });
        try {
          await page.setContent(
            `<!doctype html><style>${css()}</style><body style="margin:0">${body}</body>`,
          );
          const measured = await page.evaluate(() => {
            const box = (selector: string) => {
              const el = document.querySelector<HTMLElement>(selector);
              if (!el) throw new Error(`${selector} did not render`);
              return el.getBoundingClientRect();
            };
            const label = document.querySelector<HTMLElement>(
              '.room-channel__label',
            );
            const range = document.createRange();
            if (!label) throw new Error('the channel name did not render');
            range.selectNodeContents(label);
            return {
              name: box('.room-channel__label').width,
              text: range.getBoundingClientRect().width,
              lines: Math.round(
                box('.room-channel__label').height /
                  Number.parseFloat(getComputedStyle(label).lineHeight),
              ),
              faces: box('.project-room__faces').width,
              right: Math.max(
                ...Array.from(
                  document.querySelectorAll('.project-room__header > *'),
                  (el) => el.getBoundingClientRect().right,
                ),
              ),
            };
          });
          expect(measured.name).toBeGreaterThan(40);
          expect(measured.text).toBeLessThanOrEqual(measured.name + 1);
          expect(measured.lines).toBe(1);
          expect(measured.faces).toBeGreaterThanOrEqual(40);
          expect(measured.right).toBeLessThanOrEqual(width + 0.5);
        } finally {
          await page.close();
        }
      },
    );

    test.each([
      { width: 900, topic: '' },
      { width: 900, topic: 'Launch week' },
      { width: 1440, topic: '' },
      { width: 1440, topic: 'Launch week' },
    ])(
      'the name, who is here and the views stand on one middle line at $width px (topic: "$topic")',
      async ({ width, topic }) => {
        const title = markup(
          { ...channels[0], ...(topic ? { topic } : {}) },
          false,
          true,
        ).match(/<div class="project-room__title">[\s\S]*?<\/header>/);
        expect(title).not.toBeNull();
        const body = `<section class="project-room project-room--full"><header class="project-room__header">${title?.[0].replace('</header>', '')}
          <div class="project-room__presence"><span class="project-room__faces"><i style="display:block;width:20px;height:20px"></i></span><span class="project-room__names">Maya, Alex</span></div>
          <nav class="project-room__tabs"><button class="button button--small">Conversation</button><button class="button button--small">Notes</button></nav>
          <button class="button button--small" data-open>Open room</button></header></section>`;
        const page = await browser.newPage({
          viewport: { width, height: 700 },
        });
        try {
          await page.setContent(
            `<!doctype html><style>${css()} ${BUTTON_CSS}</style><body style="margin:0">${body}</body>`,
          );
          const middle = await page.evaluate(() => {
            const at = (selector: string) => {
              const el = document.querySelector(selector);
              if (!el) throw new Error(`${selector} did not render`);
              const box = el.getBoundingClientRect();
              return box.top + box.height / 2;
            };
            return {
              name: at('.room-channel__label'),
              settings: at('.room-channel__settings'),
              here: at('.project-room__names'),
              conversation: at('.project-room__tabs > :first-child'),
              notes: at('.project-room__tabs > :last-child'),
              open: at('[data-open]'),
            };
          });
          for (const [part, line] of Object.entries(middle))
            expect(Math.abs(line - middle.name), part).toBeLessThanOrEqual(1);
        } finally {
          await page.close();
        }
      },
    );

    test('a phone has one row: back, the name, who is here and the menu, on one middle line', async () => {
      const { container } = render(
        <section className="project-room project-room--full project-room--compact project-room--screen">
          <header className="project-room__header project-room__header--screen">
            <div className="project-room__title">
              <ProjectRoomChannelHeader
                channels={hook}
                current={channels[0]}
                canEdit
                guards={{
                  expectedProjectId: 'project',
                  expectedActorId: 'maya',
                }}
                onSelect={() => {}}
                screen={{
                  backLabel: 'Back to Launch',
                  onBack: () => {},
                  trailing: (
                    <span className="project-room__faces">
                      <i style={{ display: 'block', width: 20, height: 20 }} />
                    </span>
                  ),
                  actions: [
                    { key: 'notes', label: 'Shared notes', onSelect() {} },
                  ],
                }}
              />
            </div>
          </header>
        </section>,
      );
      const page = await browser.newPage({ viewport: VIEWPORT });
      try {
        await page.setContent(
          `<!doctype html><style>${css()}</style><body style="margin:0">${container.innerHTML}</body>`,
        );
        const bar = await page.evaluate(() => {
          const box = (el: Element | null | undefined) => {
            if (!el) throw new Error('a part of the bar did not render');
            const { top, height } = el.getBoundingClientRect();
            return { middle: top + height / 2, height };
          };
          const buttons = document.querySelectorAll(
            '.room-channel__bar button',
          );
          return {
            header: box(document.querySelector('.project-room__header')).height,
            name: box(document.querySelector('.room-channel__label')).middle,
            back: box(buttons[0]).middle,
            here: box(document.querySelector('.project-room__faces')).middle,
            menu: box(Array.from(buttons).at(-1)).middle,
          };
        });
        const { header, ...middles } = bar;
        expect(header).toBeLessThanOrEqual(64);
        for (const [part, line] of Object.entries(middles))
          expect(Math.abs(line - middles.name), part).toBeLessThanOrEqual(1);
      } finally {
        await page.close();
      }
    });

    test('the switcher shows every name in full, the longest valid one included', async () => {
      const names = await measure(
        markup(channels[1], true),
        '.room-channel-list__name',
      );
      expect(names.map((name) => name.text)).toEqual(
        channels.map((channel) => channel.name),
      );
      expect(names.filter((name) => name.clipped)).toEqual([]);
    });
  },
);

test.skipIf(chromiumAvailable)(
  'channel name geometry: Chromium not installed, cannot verify',
  () => {
    throw new Error(
      'Playwright Chromium is not installed in this worktree, so channel ' +
        'name clipping could not be measured. This is a missing precondition, ' +
        'not a passing check. Install it with `npm run install:playwright`.',
    );
  },
);
