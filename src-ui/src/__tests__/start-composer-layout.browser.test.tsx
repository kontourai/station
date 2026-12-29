import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// The entry loads before the lazy Home chunk brings in StartComposer.css.
const entryCss = resolveCssImports(resolve('src-ui/src/index.css'));

const fixture = (withMemory = false, withSkill = false) => `
  import {createRoot} from 'react-dom/client';
  import {DraftMemoryChip, DraftSkillChip} from './src-ui/src/components/chat-start/DraftStartChips';
  import {StartComposer} from './src-ui/src/components/chat-start/StartComposer';
  const entryStyles = document.createElement('style');
  entryStyles.textContent = ${JSON.stringify(entryCss)};
  document.head.append(entryStyles);
  const noop = () => {};
  createRoot(document.getElementById('root')).render(
    <StartComposer
      prompt="Tell me about this project"
      onPromptChange={noop}
      memoryChip={${withMemory} && <DraftMemoryChip mode="read-only" onRemove={noop} />}
      skillChip={${withSkill} && <DraftSkillChip title="Storyboard" onRemove={noop} />}
      agent={{status: 'ready', needsSetup: false, label: 'OpenCode', modelLabel: 'zai-coding-plan/glm-5.3-flash'}}
      project={{status: 'ready', label: 'No project', isGlobal: true}}
      onOpenAgents={noop}
      onOpenModel={noop}
      onOpenProject={noop}
      canStart
      pending={false}
      onStart={noop}
      files={{list: [], onAdd: noop, onRemove: noop}}
      voice={{state: 'idle', supported: true, onStart: noop, onStop: noop}}
      overflowActions={[{key: 'example', label: 'More settings', onSelect: noop}]}
    />
  );
`;

test('Start keeps Agent & model beside it, the trailing edge and the tools’ row at every width', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture());
  try {
    const start = page.getByRole('button', { name: 'Start', exact: true });
    const tools = page.locator('.start-composer__tools');
    const toolbar = page.locator('.start-composer__actions');
    const setup = page.getByTestId('run-setup-trigger');
    const model = setup.locator('.composer-run-control__model');
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      const buttonBox = (await start.boundingBox())!;
      const toolsBox = (await tools.boundingBox())!;
      const toolbarBox = (await toolbar.boundingBox())!;
      const setupBox = (await setup.boundingBox())!;
      // Agent & model gives its width up, so the three share one row: the
      // route leaves the name, and on a 320px phone the name leaves the
      // control. Its accessible name keeps both.
      expect(toolbarBox.height).toBe(44);
      expect(buttonBox.y).toBe(toolsBox.y);
      expect(toolsBox.x + toolsBox.width).toBeLessThanOrEqual(setupBox.x);
      expect(await model.textContent()).toBe('glm-5.3-flash');
      expect((await model.boundingBox())!.width > 0).toBe(width > 320);
      expect(await setup.getAttribute('aria-label')).toBe(
        'zai-coding-plan/glm-5.3-flash',
      );
      expect(setupBox.y + setupBox.height / 2).toBeCloseTo(
        buttonBox.y + buttonBox.height / 2,
        0,
      );
      // This standalone composer gets the full viewport, without dock gutters.
      expect(buttonBox.x - (setupBox.x + setupBox.width)).toBeCloseTo(
        width <= 360 ? 4 : 8,
        0,
      );
      expect(buttonBox.x + buttonBox.width).toBeCloseTo(
        toolbarBox.x + toolbarBox.width,
      );
      expect(buttonBox.height).toBeGreaterThanOrEqual(44);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('a long model label cannot obscure the memory choice or shrink its reset target', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture(true));
  try {
    for (const width of [320, 390, 600, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      const reset = page.getByRole('button', {
        name: 'Reset private memory to Normal',
      });
      await reset.click({ trial: true });
      const box = (await reset.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      const label = page.getByText('Don’t remember', { exact: true });
      expect(
        await label.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      await page
        .getByRole('button', { name: 'Start', exact: true })
        .click({ trial: true });
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('a visual skill chip beside Agent & model keeps its target and stays inside the box', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture(false, true),
  );
  try {
    for (const width of [320, 390, 600, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      const remove = page.getByRole('button', {
        name: 'Remove visual skill Storyboard',
      });
      await remove.click({ trial: true });
      const target = (await remove.boundingBox())!;
      expect(target.width).toBeGreaterThanOrEqual(44);
      expect(target.height).toBeGreaterThanOrEqual(44);
      // A 320px phone's row cannot hold the chip's words beside a named
      // model and Start: the words give way there, never the target.
      const label = page.getByText('Storyboard', { exact: true });
      if (width > 320)
        expect(
          await label.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
      // The chip's slot is as wide as its chips: nothing runs under the
      // tools or out of the box.
      const layout = await page.evaluate(() => {
        const box = document
          .querySelector('.start-composer__box')!
          .getBoundingClientRect();
        const controls = [
          ...document.querySelectorAll('.start-composer__bar button'),
        ].map((control) => control.getBoundingClientRect());
        return {
          outside: controls.some(
            (control) => control.left < box.left || control.right > box.right,
          ),
          overlap: controls.some((a, index) =>
            controls
              .slice(index + 1)
              .some(
                (b) =>
                  a.left < b.right &&
                  b.left < a.right &&
                  a.top < b.bottom &&
                  b.top < a.bottom,
              ),
          ),
          scroll: document.documentElement.scrollWidth,
        };
      });
      expect(layout).toEqual({ outside: false, overlap: false, scroll: width });
      await page
        .getByRole('button', { name: 'Start', exact: true })
        .click({ trial: true });
      await page.screenshot({
        path: `.kontourai/start-composer-one-row/after/skill-${width}.png`,
      });
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

// The dock's new chat, with room: the line about a missing sign-in comes and
// goes while somebody writes.
const draftFixture = `
  import {createRoot} from 'react-dom/client';
  import {useState} from 'react';
  import {StartComposer} from './src-ui/src/components/chat-start/StartComposer';
  import './src-ui/src/components/chat-start/ChatStart.css';
  const entryStyles = document.createElement('style');
  entryStyles.textContent = ${JSON.stringify(entryCss)};
  document.head.append(entryStyles);
  const noop = () => {};
  function Draft() {
    const [note, setNote] = useState();
    window.setNote = setNote;
    return <div className="chat-dock__workspace"><div className="workspace-landscape" /><div className="new-chat-modal" style={{height: '100vh'}}>
      <StartComposer
        layout="draft"
        prompt="Tell me about this project"
        onPromptChange={noop}
        agent={{status: 'ready', needsSetup: false, label: 'OpenCode'}}
        project={{status: 'ready', label: 'No project', isGlobal: true}}
        onOpenAgents={noop}
        onOpenProject={noop}
        canStart
        pending={false}
        onStart={noop}
        note={note && <>{note} <button type="button" className="button button--ghost">Sign in</button></>}
      />
    </div></div>;
  }
  createRoot(document.getElementById('root')).render(<Draft />);
`;

test('a line under the new-chat box comes and goes without moving the box', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(draftFixture);
  try {
    const box = page.locator('.start-composer__box');
    const button = page.getByRole('button', { name: 'Sign in' });
    const say = (note?: string) =>
      page.evaluate((value) => {
        (window as unknown as { setNote: (note?: string) => void }).setNote(
          value,
        );
      }, note);
    for (const { width, height, moves } of [
      { width: 390, height: 780, moves: false },
      { width: 390, height: 600, moves: false },
      { width: 320, height: 700, moves: false },
      { width: 1440, height: 800, moves: false },
      // A short dock has no room to hang it in: it takes its place there.
      { width: 1440, height: 370, moves: true },
    ]) {
      await page.setViewportSize({ width, height });
      await say();
      await expect.poll(() => button.count()).toBe(0);
      const before = (await box.boundingBox())!;
      await say(
        'Claude Code for Harbour Operations and Maintenance needs you to sign in.',
      );
      await button.waitFor();
      const after = (await box.boundingBox())!;
      const at = `${width}x${height}`;
      if (!moves) expect(after, at).toEqual(before);
      // Below the box, whole on the page, and it can be pressed.
      const line = (await button.boundingBox())!;
      expect(line.y, at).toBeGreaterThanOrEqual(after.y + after.height);
      if (!moves) expect(line.y + line.height, at).toBeLessThanOrEqual(height);
      await button.click({ trial: true });
      // Its words are read on the box's own ground, not on the landscape.
      const ground = await page.evaluate(() => {
        const of = (selector: string) =>
          getComputedStyle(document.querySelector(selector)!).backgroundColor;
        return [of('.start-composer__note > span'), of('.start-composer__box')];
      });
      expect(ground[0], at).toBe(ground[1]);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('Tab never reaches the box itself, so only its controls show a ring', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(draftFixture);
  try {
    const box = page.locator('.start-composer');
    await box.waitFor();
    // Tab never reaches the box itself, neither as it is drawn nor once it has
    // had the focus, and every control it does reach shows a ring.
    const tabThrough = async () => {
      const reached: { box: boolean; name: string; ring: string }[] = [];
      for (let step = 0; step < 24; step += 1) {
        await page.keyboard.press('Tab');
        const at = await page.evaluate(() => {
          const element = document.activeElement as HTMLElement;
          if (!element || element === document.body) return null;
          // The text field's ring is drawn by its frame.
          const drawn = element.matches('.start-composer__input')
            ? element.closest('.start-composer__box')!
            : element;
          return {
            box: element.matches('.start-composer'),
            name:
              element.getAttribute('aria-label') ?? element.textContent ?? '',
            ring: getComputedStyle(drawn).outlineStyle,
          };
        });
        if (!at) break;
        reached.push(at);
      }
      return reached;
    };
    const isRinged = (reached: Awaited<ReturnType<typeof tabThrough>>) => {
      expect(reached.length).toBeGreaterThanOrEqual(3);
      expect(reached.filter(({ box }) => box)).toEqual([]);
      expect(reached.filter(({ ring }) => ring !== 'solid')).toEqual([]);
    };
    expect(await box.getAttribute('tabindex')).toBeNull();
    isRinged(await tabThrough());
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    // What `return-focus.ts` does once the pressed control is gone.
    const ring = await box.evaluate((element: HTMLElement) => {
      element.tabIndex = -1;
      element.focus();
      return {
        focused: document.activeElement === element,
        keyboard: element.matches(':focus-visible'),
        style: getComputedStyle(element).outlineStyle,
      };
    });
    expect(ring).toEqual({ focused: true, keyboard: true, style: 'none' });
    isRinged(await tabThrough());
    await box.evaluate((element: HTMLElement) => element.focus());
    await page.keyboard.press('Shift+Tab');
    expect(
      await box.evaluate((element) => document.activeElement === element),
    ).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
