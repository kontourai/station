/** @vitest-environment jsdom */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import { keepMeridiem } from '../utils/runTime';

/**
 * Shell polish that only a real layout can show, measured with the real
 * stylesheets:
 *
 * - a plain toast is one line when it fits, its actions wrap only when the
 *   message does, and × stays at the top right either way;
 * - the phone dock sheet's panel takes focus from script and draws no ring.
 */
const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const css = [
  '../index.css',
  '../components/notifications/NotificationContainer.css',
  '../components/chat-dock/MobileInboxPanel.css',
  '../components/chat-dock/ChatDockInboxPanel.css',
  '../views/schedule/automations-list.css',
  '../components/chat-start/ChatStart.css',
  '../components/chat-start/StartComposer.css',
  '../components/editor-controls.css',
  '../components/project-sidebar/ProjectSidebar.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);
const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);

/** The structure `NotificationContainer` renders for a plain link toast. */
function toast(message: string, withActions = true) {
  return `<div class="notification-container" style="position:static;width:min(400px,calc(100vw - 40px))">
    <div class="toast-card" data-testid="toast-card">
      <div class="toast-card__header">
        <div class="toast-card__content">
          <div class="toast-card__message"><span class="toast-card__repeat">!</span><span class="toast-card__text" id="message">${message}</span><span class="toast-card__repeat"> ×3</span></div>
        </div>
        <button type="button" class="toast-card__dismiss" id="dismiss" aria-label="Dismiss notification">×</button>
      </div>
      ${
        withActions
          ? `<div class="toast-card__actions"><button type="button" class="toast-card__action toast-card__action--link" id="link">Runs</button><button type="button" class="action-overflow__trigger toast-card__more" id="more" aria-label="More actions">⋯</button></div>`
          : ''
      }
    </div>
  </div>`;
}

describe.skipIf(!chromiumAvailable)('phone shell polish', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  async function rows(width: number, html: string) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    await page.setContent(`<!doctype html><style>${css}</style>${html}`);
    const measured = await page.evaluate(() => {
      const centre = (id: string) => {
        const box = document.getElementById(id)?.getBoundingClientRect();
        return box ? Math.round(box.top + box.height / 2) : null;
      };
      const card = document
        .querySelector('.toast-card')
        ?.getBoundingClientRect();
      return {
        card: card
          ? { height: Math.round(card.height), right: Math.round(card.right) }
          : null,
        message: centre('message'),
        firstLine: (() => {
          const line = document.getElementById('message')?.getClientRects()[0];
          const text = document.getElementById('message');
          if (!line || !text) return null;
          const height = Number.parseFloat(getComputedStyle(text).lineHeight);
          return Math.round(line.top + height / 2);
        })(),
        link: centre('link'),
        more: centre('more'),
        dismiss: centre('dismiss'),
        dismissRight: Math.round(
          document.getElementById('dismiss')?.getBoundingClientRect().right ??
            0,
        ),
      };
    });
    await page.close();
    return measured;
  }

  test.each([[1440], [390]])(
    'at %ipx a short toast keeps icon, message, ×n, link, ⋯ and × on one line',
    async (width) => {
      const m = await rows(width, toast('Daily digest started'));
      for (const part of [m.link, m.more, m.dismiss]) {
        expect(
          Math.abs((part ?? 0) - (m.message ?? 0)),
          'a part of the toast left the message line',
        ).toBeLessThanOrEqual(3);
      }
      // One row of controls plus the card's padding, not two stacked rows: a
      // touch screen's 44px floor makes that row taller than a desktop's.
      expect(m.card?.height).toBeLessThanOrEqual(width < 768 ? 74 : 56);
      // × stays at the card's right edge.
      expect(m.dismissRight).toBeGreaterThan((m.card?.right ?? 0) - 24);
    },
  );

  test('a long message wraps first, the actions drop under it, and × stays level with its first line', async () => {
    const long =
      'The nightly digest failed because the connection to the engine was refused twice in a row and again';
    const m = await rows(390, toast(long));
    expect(m.link, 'the link stayed beside a wrapped message').toBeGreaterThan(
      (m.message ?? 0) + 8,
    );
    expect(m.more).toBe(m.link);
    expect(
      Math.abs((m.dismiss ?? 0) - (m.firstLine ?? 0)),
      '× left the first line',
    ).toBeLessThanOrEqual(3);
    expect(m.dismissRight).toBeGreaterThan((m.card?.right ?? 0) - 24);
  });

  test('a toast with no actions keeps × at the right edge, level with the message', async () => {
    const m = await rows(390, toast('Copied', false));
    expect(Math.abs((m.dismiss ?? 0) - (m.message ?? 0))).toBeLessThanOrEqual(
      3,
    );
    expect(m.dismissRight).toBeGreaterThan((m.card?.right ?? 0) - 24);
  });

  test('the phone dock sheet panel takes focus without painting a ring', async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    try {
      await page.setContent(
        `<!doctype html><style>${css}</style><button id="before" type="button">Open</button><section class="mobile-inbox" id="panel" tabindex="-1" style="height:200px"><button type="button">Inside</button></section>`,
      );
      // Keyboard modality first, so the engine treats the focus as visible.
      await page.keyboard.press('Tab');
      await page.evaluate(() =>
        (document.getElementById('panel') as HTMLElement).focus(),
      );
      const ring = await page.evaluate(() => {
        const panel = document.getElementById('panel') as HTMLElement;
        const style = getComputedStyle(panel);
        return {
          focused: document.activeElement === panel,
          style: style.outlineStyle,
          width: style.outlineWidth,
        };
      });
      expect(ring.focused).toBe(true);
      expect(ring.style === 'none' || ring.width === '0px').toBe(true);
      // The control inside keeps its own ring.
      await page.keyboard.press('Tab');
      const inner = await page.evaluate(() => {
        const style = getComputedStyle(document.activeElement as HTMLElement);
        return { style: style.outlineStyle, width: style.outlineWidth };
      });
      expect(inner.style).not.toBe('none');
      expect(inner.width).not.toBe('0px');
    } finally {
      await page.close();
    }
  });
  test('a phone automation row breaks at its separator, never between a time and its AM', async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    try {
      const when = keepMeridiem('Weekdays at 8:00 AM');
      const next = keepMeridiem('Next: Mon 8:00 AM');
      await page.setContent(
        `<!doctype html><style>${css}</style><div class="automations-section" style="width:120px"><div class="automations-row__when"><span id="a">${when}</span><span class="automations-row__muted" id="b">${next}</span></div></div>`,
      );
      const split = await page.evaluate(() => {
        // The line of the last digit and of the "AM" that follows it.
        const lineOf = (id: string, offset: number) => {
          const node = document.getElementById(id)?.firstChild as Text;
          const range = document.createRange();
          range.setStart(node, offset);
          range.setEnd(node, offset + 1);
          return Math.round(range.getBoundingClientRect().top);
        };
        const lines = (id: string) => {
          const text = document.getElementById(id)?.textContent ?? '';
          const meridiem = text.search(/[AP]M/);
          return {
            digit: lineOf(id, meridiem - 2),
            meridiem: lineOf(id, meridiem),
          };
        };
        return { a: lines('a'), b: lines('b') };
      });
      expect(split.a.meridiem, 'AM fell onto a line of its own').toBe(
        split.a.digit,
      );
      expect(split.b.meridiem, 'AM fell onto a line of its own').toBe(
        split.b.digit,
      );
    } finally {
      await page.close();
    }
  });
  test('a short desktop dock keeps the Station visible while the setup list scrolls', async () => {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
    });
    try {
      await page.setContent(`<!doctype html><style>${css}</style>
        <div class="new-chat-modal" style="height:380px;width:508px">
          <div class="chat-start__body new-chat-draft__body">
            <section class="chat-start__setup">
              <div class="chat-start__recent-heading"><h4>Connect an engine or model to start chatting</h4></div>
              <ul class="chat-start__setup-agents">
                ${['Claude Code', 'Codex', 'Muse'].map((name) => `<li class="chat-start__setup-agent"><strong>${name}</strong><details><summary>Details</summary></details></li>`).join('')}
              </ul>
              <div class="chat-start__setup-actions"><button>Set up an engine</button></div>
            </section>
          </div>
          <form class="start-composer start-composer--draft">
            <div class="start-composer__destination"><h2>What would you like to do?</h2></div>
            <div class="start-composer__box">
              <textarea class="start-composer__input"></textarea>
              <div class="start-composer__actions"><button class="start-composer__start">Start</button></div>
              <div class="attached-notice attached-notice--line start-composer__edge"><div class="attached-notice__rest"><div class="start-composer__location"><span class="start-composer__station">Runs on Station</span></div></div></div>
            </div>
          </form>
        </div>`);
      const dock = page.locator('.new-chat-modal');
      const location = page.locator('.start-composer__location');
      const action = page.getByRole('button', { name: 'Set up an engine' });
      const bounds = (element: typeof dock) =>
        element.evaluate((node) => node.getBoundingClientRect().bottom);
      const bottom = await bounds(location);
      expect(bottom).toBeLessThanOrEqual(await bounds(dock));
      const body = page.locator('.new-chat-draft__body');
      expect(await bounds(action)).toBeGreaterThan(await bounds(body));
      await action.scrollIntoViewIfNeeded();
      expect(await bounds(action)).toBeLessThanOrEqual(await bounds(body));
      expect(await bounds(location)).toBe(bottom);
    } finally {
      await page.close();
    }
  });

  test("the new-chat setup banner is not cut: its body keeps its content's height, the composer gives way", async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    try {
      // The dock's new-chat draft at phone size: a banner as tall as the real
      // one (three agents), above a composer that does not fit beside it.
      await page.setContent(
        `<!doctype html><style>${css}</style><div class="new-chat-modal" style="height:739px;width:390px;container-type:size"><div class="chat-start__body new-chat-draft__body"><div class="chat-start__setup"><div style="height:312px">setup</div></div></div><div class="start-composer"><div style="height:340px">composer</div></div></div>`,
      );
      const m = await page.evaluate(() => {
        const body = document.querySelector('.new-chat-draft__body');
        return {
          client: body?.clientHeight ?? 0,
          scroll: body?.scrollHeight ?? 0,
        };
      });
      expect(m.client, 'the banner body is clipped and scrolls').toBe(m.scroll);
    } finally {
      await page.close();
    }
  });

  test("a phone composer draws one focus ring, the box's, not a second halo on the field", async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    try {
      await page.setContent(
        `<!doctype html><style>${css}</style><div class="start-composer"><div class="start-composer__box"><textarea class="editor-textarea start-composer__input"></textarea><button type="button">Start</button></div></div>`,
      );
      await page.keyboard.press('Tab');
      await page.evaluate(() =>
        (document.querySelector('textarea') as HTMLElement).focus(),
      );
      const rings = await page.evaluate(() => {
        const field = getComputedStyle(
          document.querySelector('textarea') as Element,
        );
        const box = getComputedStyle(
          document.querySelector('.start-composer__box') as Element,
        );
        return {
          fieldShadow: field.boxShadow,
          fieldOutline: field.outlineStyle,
          boxOutline: box.outlineStyle,
          boxWidth: box.outlineWidth,
        };
      });
      expect(rings.boxOutline).toBe('solid');
      expect(rings.boxWidth).toBe('2px');
      expect(rings.fieldOutline).toBe('none');
      expect(rings.fieldShadow, 'a second ring on the field').toBe('none');
    } finally {
      await page.close();
    }
  });

  test.each([
    [1440, 900],
    [390, 844],
  ])(
    "the docked composer draws one focus ring, the capsule's, at %ipx",
    async (width, height) => {
      const page = await browser.newPage({ viewport: { width, height } });
      try {
        // The structure `ChatInputArea` renders around the message field.
        await page.setContent(
          `<!doctype html><style>${css}</style><main class="app__main"><div class="chat-dock chat-dock--bottom"><div class="chat-input"><div class="chat-input__capsule"><fieldset class="chat-input__textarea-wrapper" aria-label="Message composer" tabindex="-1"><textarea aria-label="Message"></textarea></fieldset><button type="button">Send</button></div></div></div></main>`,
        );
        await page.keyboard.press('Tab');
        await page.evaluate(() =>
          (document.querySelector('textarea') as HTMLElement).focus(),
        );
        const rings = await page.evaluate(() => {
          const read = (selector: string) => {
            const style = getComputedStyle(
              document.querySelector(selector) as Element,
            );
            return {
              outlineStyle: style.outlineStyle,
              outlineWidth: style.outlineWidth,
              boxShadow: style.boxShadow,
            };
          };
          return {
            field: read('textarea'),
            wrapper: read('.chat-input__textarea-wrapper'),
            capsule: read('.chat-input__capsule'),
          };
        });
        expect(rings.capsule.outlineStyle).toBe('solid');
        expect(rings.capsule.outlineWidth).toBe('2px');
        expect(rings.field.outlineStyle, 'a ring on the field').toBe('none');
        expect(rings.field.boxShadow, 'a halo on the field').toBe('none');
        expect(rings.wrapper.outlineStyle, 'a ring on the field set').toBe(
          'none',
        );
        expect(rings.wrapper.boxShadow).toBe('none');
      } finally {
        await page.close();
      }
    },
  );

  test('the desktop dock’s chats panel takes script focus without a ring, and a control inside keeps its own', async () => {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
    });
    try {
      await page.setContent(
        `<!doctype html><style>${css}</style><aside class="chat-dock-inbox" aria-label="Chats" tabindex="-1"><button type="button" id="inside">Open chat</button></aside>`,
      );
      await page.keyboard.press('Tab');
      await page.evaluate(() =>
        (document.querySelector('aside') as HTMLElement).focus(),
      );
      const panel = await page.evaluate(() => {
        const style = getComputedStyle(
          document.querySelector('aside') as Element,
        );
        return { style: style.outlineStyle, width: style.outlineWidth };
      });
      expect(panel.style, 'a ring around the whole panel').toBe('none');
      await page.keyboard.press('Tab');
      const control = await page.evaluate(() => {
        const inside = document.getElementById('inside') as HTMLElement;
        return {
          focused: document.activeElement === inside,
          style: getComputedStyle(inside).outlineStyle,
        };
      });
      expect(control.focused).toBe(true);
      expect(control.style, 'the control lost its keyboard ring').not.toBe(
        'none',
      );
    } finally {
      await page.close();
    }
  });

  test('the phone drawer header does not fill as hovered under the finger that opened it, and a desktop one still does', async () => {
    const hovered = async (width: number) => {
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      try {
        await page.setContent(
          `<!doctype html><style>${css}</style><nav class="sidebar sidebar--expanded"><div class="sidebar__header"><button type="button" class="sidebar__home-button" id="home">Station</button></div></nav>`,
        );
        await page.hover('#home');
        return await page.evaluate(
          () =>
            getComputedStyle(document.getElementById('home') as Element)
              .backgroundColor,
        );
      } finally {
        await page.close();
      }
    };
    expect(await hovered(390), 'the phone drawer filled on open').toBe(
      'rgba(0, 0, 0, 0)',
    );
    expect(
      await hovered(1200),
      'the control: a desktop sidebar still shows hover',
    ).not.toBe('rgba(0, 0, 0, 0)');
  });
});
