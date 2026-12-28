import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// The production conversation, message box and @ list, in one column as a
// channel has them. `window.room.agents` answers the wait for the agents.
const fixture = (messages: number) => `
import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {RoomConversation} from './src-ui/src/components/room/RoomConversation';
import {RoomComposer} from './src-ui/src/components/room/RoomComposer';
import {RoomMentionPicker, useRoomMention} from './src-ui/src/components/room/RoomMentionPicker';
import './src-ui/src/views/project-page/ProjectRoom.css';
const rows = Array.from({length: ${messages}}, (_, index) => ({
  id: 'm' + index, kind: 'message', text: 'Message ' + index,
  author: {id: index % 2 ? 'maya' : 'jonas', label: index % 2 ? 'Maya Chen' : 'Jonas Berg', agent: false},
  at: new Date(Date.UTC(2026, 10, 3, 9, 0) + index * 7 * 60000).toISOString(),
}));
const person = (name) => ({id: name, name, agent: false, ready: true, description: 'Here now'});
const agent = (name) => ({id: name, name, agent: true, ready: true, description: 'Reviews changes'});
const PEOPLE = [person('Jonas Berg'), person('Maya Chen')];
const AGENTS = [agent('Scout'), agent('Reviewer of release notes, changelogs and every announcement'), agent('Planner'), agent('Writer')];
function Room() {
  const [value, setValue] = useState('');
  const [found, setFound] = useState(true);
  window.room = {agents: setFound};
  const mention = useRoomMention({candidates: found ? [...PEOPLE, ...AGENTS] : PEOPLE, enabled: true,
    onPick: (candidate) => setValue('@' + candidate.name + ' ')});
  return <section className="project-room project-room--full" style={{height: '100dvh', display: 'flex', flexDirection: 'column'}}>
    <RoomConversation label="Conversation" rows={rows} />
    <RoomComposer id="room" label="Message #general" placeholder="Message #general" value={value} canSend sendLabel="Send message"
      onSend={() => {}} onValueChange={(next, caret) => { setValue(next); mention.find(next, caret); }}
      inputProps={{onKeyDown: mention.onKeyDown}}
      below={<RoomMentionPicker id="mentions" state={mention} loading={!found} onClearQuery={() => {}} />} />
  </section>;
}
createRoot(document.getElementById('root')).render(<Room />);
`;

async function open(messages: number, width: number, height = 844) {
  const mounted = await scrollBrowserFixture(fixture(messages), [], {
    viewport: { width, height },
  });
  const shell = await mounted.page.addStyleTag({
    content: resolveCssImports(resolve(import.meta.dirname, '../index.css')),
  });
  await shell.evaluate((style) => document.head.prepend(style));
  await mounted.page.locator('.room-conversation__scroller').waitFor();
  await still(mounted.page);
  return mounted;
}

const still = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => setTimeout(done, 60)),
        ),
      ),
  );
const field = (page: Page) =>
  page.getByRole('textbox', { name: 'Message #general' });
const options = (page: Page) => page.getByRole('option');

/** Where the newest message and the list stand, and what is seen of the list. */
const look = (page: Page) =>
  page.evaluate(() => {
    const messages = [
      ...document.querySelectorAll('.room-row--message .room-message-text'),
    ].map((message) => message.getBoundingClientRect());
    const list = document.querySelector('.room-mention-picker');
    const box = list?.getBoundingClientRect();
    const field = document
      .querySelector('.room-composer__frame')!
      .getBoundingClientRect();
    return {
      first: Math.round(messages[0]!.top),
      newest: Math.round(messages.at(-1)!.bottom),
      top: box && Math.round(box.top),
      width: box && Math.round(box.width),
      // Against the edges of the message box.
      left: box && Math.round(box.left - field.left),
      right: box && Math.round(field.right - box.right),
      rows: box
        ? [...list!.querySelectorAll('[role="option"]')].filter((option) => {
            const own = option.getBoundingClientRect();
            return own.top >= box.top - 1 && own.bottom <= box.bottom + 1;
          }).length
        : 0,
    };
  });

test.each([
  { messages: 3, width: 390 },
  { messages: 40, width: 390 },
  { messages: 40, width: 1440 },
  { messages: 200, width: 1440 },
])(
  'a reader at the end sees the newest message over the @ list, and all come back ($messages messages, $width px)',
  async ({ messages, width }) => {
    const { browser, page, errors } = await open(messages, width);
    try {
      const before = await look(page);
      await field(page).fill('@');
      await options(page).first().waitFor();
      await still(page);
      const opened = await look(page);
      expect(opened.newest).toBeLessThan(opened.top!);
      expect(opened.newest).toBeLessThan(before.newest);
      expect(opened.rows).toBe(4);
      // As wide as the room on a phone, as its names on a computer.
      expect(opened.left).toBe(0);
      if (width === 390) expect(opened.right).toBe(0);
      else expect(opened.width).toBeLessThanOrEqual(450);

      // Typing a name narrows the list and moves no message.
      await field(page).fill('@may');
      await expect.poll(() => options(page).count()).toBe(1);
      await still(page);
      expect((await look(page)).newest).toBe(opened.newest);

      await field(page).press('Escape');
      await still(page);
      expect(await look(page)).toEqual(before);

      await field(page).fill('@');
      await options(page).first().waitFor();
      await options(page).first().click();
      await still(page);
      expect(await field(page).inputValue()).toBe('@Jonas Berg ');
      expect((await look(page)).newest).toBe(before.newest);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test('nothing moves for a reader further up', async () => {
  const { browser, page } = await open(40, 390);
  try {
    await page.locator('.room-conversation__scroller').hover();
    await page.mouse.wheel(0, -900);
    await page.getByRole('button', { name: /Jump to latest/ }).waitFor();
    await still(page);
    const { first } = await look(page);
    await field(page).fill('@');
    await options(page).first().waitFor();
    await still(page);
    expect((await look(page)).first).toBe(first);
    await field(page).press('Escape');
    await still(page);
    expect((await look(page)).first).toBe(first);
  } finally {
    await browser.close();
  }
});

test('agents that arrive later move no message a second time', async () => {
  const { browser, page } = await open(40, 390);
  try {
    await page.evaluate(() =>
      (
        window as unknown as { room: { agents(found: boolean): void } }
      ).room.agents(false),
    );
    await field(page).fill('@');
    await page.getByText('Finding agents…').last().waitFor();
    await still(page);
    const { newest } = await look(page);
    await page.evaluate(() =>
      (
        window as unknown as { room: { agents(found: boolean): void } }
      ).room.agents(true),
    );
    await expect.poll(() => options(page).count()).toBe(6);
    await still(page);
    const found = await look(page);
    expect(found.newest).toBe(newest);
    expect(found.newest).toBeLessThan(found.top!);
  } finally {
    await browser.close();
  }
});

test('the arrows reach the rows below the fourth, and a long name keeps its Agent mark', async () => {
  const { browser, page } = await open(3, 390);
  try {
    await field(page).fill('@');
    await options(page).first().waitFor();
    for (let step = 0; step < 5; step += 1)
      await field(page).press('ArrowDown');
    const inView = (index: number) =>
      options(page)
        .nth(index)
        .evaluate((option) => {
          const list = option.closest('.room-mention-picker')!;
          const own = option.getBoundingClientRect();
          const box = list.getBoundingClientRect();
          return own.top >= box.top - 1 && own.bottom <= box.bottom + 1;
        });
    await expect.poll(() => inView(5)).toBe(true);
    const long = await options(page)
      .nth(3)
      .evaluate((option) => {
        const name = option.querySelector('.room-mention-picker__label')!;
        const mark = option.querySelector('.room-row__badge')!;
        return {
          shortened: name.scrollWidth > name.clientWidth,
          mark:
            option.getBoundingClientRect().right -
            mark.getBoundingClientRect().right,
          read: option.textContent,
        };
      });
    expect(long.shortened).toBe(true);
    expect(long.mark).toBeGreaterThanOrEqual(0);
    expect(long.read).toContain('every announcement');
  } finally {
    await browser.close();
  }
});

test('beside a phone’s keyboard it is two and a half rows, and the newest message is still read', async () => {
  // What the keyboard leaves of an 844 px phone.
  const { browser, page } = await open(40, 390, 508);
  try {
    await page.evaluate(() =>
      document.documentElement.style.setProperty(
        '--visual-viewport-bottom-inset',
        '2px',
      ),
    );
    await field(page).fill('@');
    await options(page).first().waitFor();
    await still(page);
    const opened = await look(page);
    expect(opened.rows).toBe(2);
    expect(opened.newest).toBeLessThan(opened.top!);
    const top = await page
      .locator('.room-conversation__scroller')
      .evaluate((room) => room.getBoundingClientRect().top);
    expect(opened.newest).toBeGreaterThan(top + 20);
  } finally {
    await browser.close();
  }
});
