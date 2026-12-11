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
    <div className="review-avatar">
      <RoomAvatar name="Agent" agent />
      <span className="review-avatar__starter"><RoomAvatar name="J" /></span>
    </div>
    <div className="message">
      <CodeBlockFrame lang="ts" code="const probe = 1;" html={null} />
      <span className="message-meta__time" data-probe="timestamp">2m</span>
    </div>
  </div>);
`;

test('#4403: dock, chip, code and tooltip text read at 12px or more on a phone; a timestamp may be 11px', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  try {
    await page.addStyleTag({
      content: [
        '../index.css',
        '../views/task-workspace/review/TaskReviewLayout.css',
      ]
        .map((file) => resolveCssImports(resolve(import.meta.dirname, file)))
        .join('\n'),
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
    const reviewAvatars = page.locator('.review-avatar .task-room-avatar');
    const compactInitials = await reviewAvatars.evaluateAll((avatars) =>
      avatars.map((avatar) =>
        Number.parseFloat(getComputedStyle(avatar).fontSize),
      ),
    );
    expect(compactInitials).toHaveLength(2);
    for (const size of compactInitials) expect(size).toBeGreaterThanOrEqual(11);
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--st-font-scale', '1.25');
    });
    const [mainRight, starterLeft] = await reviewAvatars.evaluateAll(
      ([main, starter]) => [
        main.getBoundingClientRect().right,
        starter.getBoundingClientRect().left,
      ],
    );
    expect(starterLeft).toBeGreaterThanOrEqual(mainRight);
  } finally {
    await browser.close();
  }
});
