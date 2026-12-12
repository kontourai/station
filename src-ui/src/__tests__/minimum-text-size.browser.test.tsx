import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// The chrome the audit measured under 12px on a Pixel 7 (#4403 A41): the
// dock subtitle ("Codex", 9px), the engine and approval chips (10px), the
// code-block text (10.8px), and a timestamp (11px, which stays: metadata).
const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {NewChatAction} from './src-ui/src/components/NewChatAction';
import {CodeBlockFrame} from './src-ui/src/components/chat/CodeBlockFrame';
import {EngineChip} from './src-ui/src/components/badges/EngineChip';
import {OwnerChip} from './src-ui/src/components/badges/OwnerChip';
import {Count} from './src-ui/src/components/Count';
import {RoomAvatar} from './src-ui/src/components/room/RoomAvatar';
import {StatusChip} from './src-ui/src/components/StatusChip';
createRoot(document.getElementById('root')).render(
  <div className="chat-dock">
    <NewChatAction iconOnly />
    <span className="chat-dock__mobile-eyebrow" data-probe="dock subtitle">Codex</span>
    <span data-probe="engine chip"><EngineChip engine={{name:"Codex"}} /></span>
    <span data-probe="attribution chip"><OwnerChip owner={{id:"station:local",label:"Station"}} /></span>
    <div id="chip-family">
      <StatusChip tone="active" running>Working</StatusChip>
      <Count value={4} />
      <Count value={2} attention />
      <Count value={1} quiet />
    </div>
    <div className="room-thread-summary__faces">
      <RoomAvatar name="Morgan Wallace" />
      <RoomAvatar name="Dana Morris" />
    </div>
    {['Morgan Wallace', 'Dana Morris'].map((name) => (
      <div className="review-avatar" key={name}>
        <RoomAvatar name={name} agent />
        <span className="review-avatar__starter"><RoomAvatar name="J" /></span>
      </div>
    ))}
    <div className="message">
      <CodeBlockFrame lang="ts" code="const probe = 1;" html={null} />
      <span className="message-meta__time" data-probe="timestamp">2m</span>
    </div>
  </div>);
`;

test('#4403: dock, chip, code and tooltip text read at 12px or more on a phone; a timestamp may be 11px', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  try {
    const hanken = readFileSync(
      resolve(
        import.meta.dirname,
        '../../../src-desktop/fonts/hanken-grotesk-latin.woff2',
      ),
    ).toString('base64');
    await page.addStyleTag({
      content: [
        '../index.css',
        '../components/room/RoomThreadSummary.css',
        '../views/task-workspace/review/TaskReviewLayout.css',
      ]
        .map((file) => resolveCssImports(resolve(import.meta.dirname, file)))
        .join('\n'),
    });
    await page.addStyleTag({
      content: `
        @font-face {
          font-family: "Avatar Test Hanken";
          src: url(data:font/woff2;base64,${hanken}) format("woff2");
          font-weight: 100 900;
        }
        .task-room-avatar { --k-font-ui: "Avatar Test Hanken"; }
      `,
    });
    await page.setViewportSize({ width: 412, height: 915 });
    await page.locator('.code-block-body code').waitFor();
    const sizes = await page.evaluate(() => {
      const size = (element: Element | null) =>
        element ? Number.parseFloat(getComputedStyle(element).fontSize) : NaN;
      const probes = Object.fromEntries(
        [...document.querySelectorAll('[data-probe]')].map((element) => [
          element.getAttribute('data-probe'),
          size(element.querySelector('.tag') ?? element),
        ]),
      );
      return {
        ...probes,
        'code block': size(document.querySelector('.code-block-body code')),
      };
    });
    for (const label of [
      'dock subtitle',
      'engine chip',
      'attribution chip',
      'code block',
    ])
      expect(sizes[label], label).toBeGreaterThanOrEqual(12);
    expect(sizes.timestamp).toBeGreaterThanOrEqual(11);
    await page.keyboard.press('Tab');
    const tooltip = page.getByRole('tooltip', { name: 'New chat' });
    await tooltip.waitFor({ state: 'visible' });
    expect(
      await tooltip.evaluate((element) =>
        Number.parseFloat(getComputedStyle(element).fontSize),
      ),
      'New chat tooltip',
    ).toBeGreaterThanOrEqual(12);
    expect(errors).toEqual([]);
    const compactChipSizes = await page.evaluate(() => {
      document.documentElement.style.setProperty('--st-font-scale', '0.85');
      return [
        ...document.querySelectorAll('#chip-family > span, [data-probe] .tag'),
      ].map((element) => Number.parseFloat(getComputedStyle(element).fontSize));
    });
    expect(compactChipSizes).toHaveLength(6);
    for (const size of compactChipSizes)
      expect(size).toBeGreaterThanOrEqual(11);
    const loaded = await page.evaluate(
      async () =>
        (await document.fonts.load('600 11px "Avatar Test Hanken"')).length,
    );
    expect(loaded).toBe(1);
    const reviewAvatars = page.locator('.review-avatar');
    const wideAvatars = page.locator(
      '.review-avatar > .task-room-avatar, .room-thread-summary__faces > .task-room-avatar',
    );
    for (const scale of [0.85, 1, 1.25]) {
      await page.evaluate((value) => {
        document.documentElement.style.setProperty(
          '--st-font-scale',
          String(value),
        );
      }, scale);
      const measurements = await wideAvatars.evaluateAll((avatars) =>
        avatars.map((avatar) => {
          const text = document.createRange();
          text.selectNodeContents(avatar);
          const { width, height } = avatar.getBoundingClientRect();
          return {
            initials: avatar.textContent,
            size: Number.parseFloat(getComputedStyle(avatar).fontSize),
            width,
            height,
            textWidth: text.getBoundingClientRect().width,
            contentWidth: avatar.clientWidth,
            scrollWidth: avatar.scrollWidth,
          };
        }),
      );
      expect(measurements.map(({ initials }) => initials)).toEqual([
        'MW',
        'DM',
        'MW',
        'DM',
      ]);
      for (const face of measurements) {
        const context = `${face.initials} at ${scale * 100}%`;
        expect(face.size, context).toBe(Math.max(11, 11 * scale));
        expect(face.scrollWidth, context).toBeLessThanOrEqual(
          face.contentWidth,
        );
        expect(face.textWidth, context).toBeLessThanOrEqual(face.contentWidth);
        expect(face.height, context).toBeCloseTo(face.width);
      }
      const positions = await reviewAvatars.evaluateAll((avatars) =>
        avatars.map((avatar) => ({
          mainRight: avatar.getBoundingClientRect().right,
          starterLeft: avatar
            .querySelector('.review-avatar__starter')!
            .getBoundingClientRect().left,
        })),
      );
      for (const { mainRight, starterLeft } of positions)
        expect(starterLeft).toBeGreaterThanOrEqual(mainRight);
    }
  } finally {
    await browser.close();
  }
});
