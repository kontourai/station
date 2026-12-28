/**
 * The new-chat composer's bar is one row at every width: attach, voice and
 * More at the leading edge, then Agent & model against Start at the trailing
 * edge. Agent & model gives its width up instead of taking a second row. A
 * `route/model` label reads as its model. Drop the effort, then the model,
 * then the Agent name if it cannot fit in full. The marks, caret and the
 * control's accessible name and tooltip stay available.
 *
 * Where the chat runs (the Station, the checkout or worktree, the folder) is
 * under the box. The workspace choice used to sit in the bar, where on a
 * phone it took a row of its own, pushed Start to a third and left the model
 * name six letters.
 *
 * That line is one row of compact pickers: the Station and the workspace
 * choice are the same bare picker with the same caret, and the folder is
 * plain words in their size and ink. The workspace choice used to be a
 * bordered pill. The button now opens a menu with the current choice marked.
 *
 * The real StartComposer and stylesheets in Chromium, in the dock draft's
 * frame. 525px is a large phone's CSS width.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  scrollBrowserFixture,
  serveStationFonts,
} from './scroll-browser-fixture';

const OUT = resolve('.kontourai/start-composer-phone-row');
mkdirSync(OUT, { recursive: true });
const ROW_OUT = resolve('.kontourai/start-composer-one-row/after');
mkdirSync(ROW_OUT, { recursive: true });

const css = [
  'src-ui/src/index.css',
  'src-ui/src/components/control-surfaces.css',
]
  .map((path) => resolveCssImports(resolve(path)))
  .join('\n');

const fixture = `
  import {createRoot} from 'react-dom/client';
  import {useState} from 'react';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {StartComposer} from './src-ui/src/components/chat-start/StartComposer';
  import {ComposerChoice} from './src-ui/src/components/ComposerChoice';
  import {ArrowDownGlyph, MonitorGlyph} from './src-ui/src/components/icons/Glyph';
  import './src-ui/src/components/chat-start/ChatStart.css';
  import './src-ui/src/components/editor-controls.css';
  // The app's order: the entry sheets first, component sheets after.
  const entry = document.createElement('style');
  entry.textContent = ${JSON.stringify(css)};
  document.head.append(entry);
  const client = new QueryClient({defaultOptions:{queries:{retry:false,enabled:false}}});
  const noop = () => {};
  const claude = {slug:'claude', name:'Claude Code', engineId:'claude'};
  const opencode = {slug:'opencode', name:'OpenCode', engineId:'opencode'};
  // A second engine's mark beside the Agent's, and Full access.
  const marked = {executionAgent: {slug:'codex', name:'Codex', engineId:'codex'}};
  const fullAccess = (control) => <>
    {control}
    <ComposerChoice caption="Permissions" value="Full access" aria-label="Permissions: Full access" safetyLabel="Full access" />
  </>;
  function App() {
    const [mode, setMode] = useState('shared');
    const [start, setStart] = useState({model: 'zai-coding-plan/GLM-5.4', marked: false});
    window.setStart = setStart;
    const [noCopies, setNoCopies] = useState();
    window.setNoCopies = setNoCopies;
    return <div className="new-chat-modal new-chat-draft" style={{display:'flex',flexDirection:'column',height:'100vh'}}>
      <StartComposer
        layout="draft"
        prompt=""
        onPromptChange={noop}
        agent={{status: 'ready', needsSetup: false, agent: start.claude ? claude : opencode, modelLabel: start.model, ...(start.marked ? marked : {})}}
        modelRow={start.marked ? fullAccess : undefined}
        project={{status: 'ready', label: 'Station', isGlobal: false, folder: 'Runs in kontourai/station'}}
        onOpenAgents={noop}
        onOpenModel={noop}
        onOpenProject={noop}
        onClearProject={noop}
        workspace={{mode, onChange: setMode, unavailableReason: noCopies}}
        stationControl={
          <button type="button" className="choice-trigger start-composer__station" aria-haspopup="dialog" aria-label="Runs on attic-media. Choose where this work runs">
            <MonitorGlyph className="start-composer__station-mark" /><span>Runs on attic-media</span><ArrowDownGlyph className="choice-caret" />
          </button>
        }
        canStart
        pending={false}
        onStart={noop}
        files={{list: [], onAdd: noop, onRemove: noop}}
        voice={{state: 'idle', supported: true, onStart: noop, onStop: noop}}
        overflowActions={[{key: 'example', label: 'More settings', onSelect: noop}]}
      />
    </div>;
  }
  createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><App/></QueryClientProvider>);
`;

type Box = { x: number; y: number; width: number; height: number };
const middle = (box: Box) => box.y + box.height / 2;
const right = (box: Box) => box.x + box.width;

// One line of a control's label, in the control's own font.
const SHORT = 'GLM-5.4';
const NAMES = {
  // Shorter than the least width: it shows wherever it fits whole.
  tiny: { label: 'o3', shown: 'o3' },
  short: { label: SHORT, shown: SHORT },
  // 23 characters: the route gives way first.
  route: { label: 'zai-coding-plan/GLM-5.4', shown: SHORT },
  // 40 characters, and not a route: nothing to drop but its end.
  long: {
    label: 'GPT 6.3 Astra Extended Reasoning Preview',
    shown: 'GPT 6.3 Astra Extended Reasoning Preview',
  },
} as const;
const WIDTHS = [320, 360, 390, 525, 1440] as const;

/** Two frames: one for React, one for what its observers reported. */
const settled = (page: import('@playwright/test').Page) =>
  page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );

const readBar = (page: import('@playwright/test').Page) =>
  page.evaluate(() => {
    const form = document.querySelector('.start-composer')!;
    const one = (selector: string) => form.querySelector(selector)!;
    const rect = (element: Element) => {
      const box = element.getBoundingClientRect();
      return {
        left: box.left,
        right: box.right,
        top: box.top,
        bottom: box.bottom,
        width: box.width,
        height: box.height,
        middle: box.top + box.height / 2,
      };
    };
    const frame = one('.start-composer__box');
    const frameStyle = getComputedStyle(frame);
    const inner = {
      left:
        rect(frame).left +
        Number.parseFloat(frameStyle.borderLeftWidth) +
        Number.parseFloat(frameStyle.paddingLeft),
      right:
        rect(frame).right -
        Number.parseFloat(frameStyle.borderRightWidth) -
        Number.parseFloat(frameStyle.paddingRight),
    };
    const setup = one('[data-testid="run-setup-trigger"]');
    const start = one('.start-composer__start');
    const model = one('.composer-run-control__model');
    const line = rect(one('.composer-run-control__label'));
    const agent = one('.composer-run-control__agent');
    const shows = (element: Element) => rect(element).width > 0;
    const controls = [...one('.start-composer__bar').querySelectorAll('button')]
      .filter((control) => control.getClientRects().length > 0)
      .map(rect);
    const safety = form.querySelector('.composer-run-control__safety');
    return {
      inner,
      actions: rect(one('.start-composer__actions')),
      tools: rect(one('.start-composer__tools')),
      setup: rect(setup),
      start: rect(start),
      marks: rect(one('.composer-run-control__agent-mark')),
      engineMark: form.querySelector('.composer-run-control__engine-mark')
        ? rect(one('.composer-run-control__engine-mark'))
        : null,
      caret: rect(one('.composer-run-control .choice-caret')),
      safety: safety
        ? { ...rect(safety), ink: getComputedStyle(safety).color }
        : null,
      caution: (() => {
        const swatch = document.createElement('span');
        swatch.style.color = 'var(--k-caution)';
        form.append(swatch);
        const ink = getComputedStyle(swatch).color;
        swatch.remove();
        return ink;
      })(),
      line,
      agent: {
        ...rect(agent),
        text: agent.textContent,
        shown: shows(agent),
        cut: agent.scrollWidth > agent.clientWidth,
      },
      model: {
        ...rect(model),
        text: model.textContent,
        shown: shows(model),
        scrollWidth: model.scrollWidth,
        clientWidth: model.clientWidth,
        cut: model.scrollWidth > model.clientWidth,
      },
      name: setup.getAttribute('aria-label'),
      title: setup.getAttribute('title'),
      startText: start.textContent,
      startCut: start.scrollWidth > start.clientWidth,
      controls,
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

test('the start picker shows only whole names on one line and keeps the full selection accessible', async () => {
  // The fixture aborts font requests. Both the model and the Start button
  // beside it are wider in the Linux fallback than in Station.
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture,
    [],
    {},
    serveStationFonts,
  );
  try {
    await page.getByRole('button', { name: 'Dictate message' }).waitFor();
    for (const font of ['400 13px "DM Sans"', '500 13px "Hanken Grotesk"']) {
      const loaded = await page.evaluate(async (font) => {
        const faces = await document.fonts.load(font);
        return faces.some((face) => face.status === 'loaded');
      }, font);
      expect(loaded, `Could not load ${font} for the start bar`).toBe(true);
    }
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    for (const theme of ['light', 'dark']) {
      await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
      }, theme);
      for (const width of [390, 360, 320, 412, 1440, 390]) {
        await page.setViewportSize({ width, height: 844 });
        let caret: number | undefined;
        for (const name of [
          'Opus 4.1',
          'Sonnet 5.6',
          'Sonnet 5.6 Extended',
          'Opus 4.1',
        ]) {
          const model = `Claude ${name}`;
          await page.evaluate((model) => {
            Reflect.get(window, 'setStart')({ model, claude: true });
          }, model);
          await settled(page);
          const bar = await readBar(page);
          if (name === 'Sonnet 5.6' || name === 'Opus 4.1')
            await page.screenshot({
              path: `${OUT}/claude-${width}-${theme}-${name}.png`,
            });
          expect(bar.name).toBe(`Claude Code · ${model}`);
          expect(bar.title).toBe(bar.name);
          expect(bar.overlap).toBe(false);
          const at = `${name}, ${width}px: ${JSON.stringify(bar)}`;
          // With three tools the narrowest bars keep the mark and caret.
          expect(bar.agent.shown, at).toBe(width >= 390);
          if (width < 390) {
            expect(bar.marks.width, at).toBe(24);
            expect(bar.caret.width, at).toBe(14);
            expect(bar.model.shown, at).toBe(false);
            continue;
          }
          expect(bar.agent.cut, at).toBe(false);
          expect(bar.agent.text, at).toBe('Claude Code');
          expect(bar.agent.middle, at).toBeCloseTo(bar.setup.middle, 0);
          expect(bar.agent.left, at).toBeGreaterThanOrEqual(bar.line.left);
          expect(bar.agent.right, at).toBeLessThanOrEqual(bar.line.right);
          expect(bar.model.shown, at).toBe(width === 1440);
          caret ??= bar.caret.left;
          expect(bar.caret.left, at).toBeCloseTo(caret, 0);
          const visible = (
            await page
              .locator('.composer-run-control__label > :visible')
              .allTextContents()
          ).join('');
          expect(visible, at).toBe(width === 1440 ? bar.name : 'Claude Code');
          if (bar.model.shown) {
            expect(bar.model.cut, at).toBe(false);
            expect(bar.model.middle, at).toBeCloseTo(bar.agent.middle, 0);
            expect(bar.model.left, at).toBeGreaterThanOrEqual(bar.agent.right);
            expect(bar.model.right, at).toBeLessThanOrEqual(bar.line.right);
          }
        }
        await page.evaluate(() =>
          Reflect.get(window, 'setStart')({ claude: true }),
        );
        await settled(page);
        const trigger = page.getByTestId('run-setup-trigger');
        expect(await trigger.getAttribute('aria-label')).toBe('Claude Code');
        await page.screenshot({ path: `${OUT}/agent-${width}-${theme}.png` });
        const label = trigger.locator('.composer-choice__value');
        const size = await label.evaluate((el) => ({
          width: el.clientWidth,
          content: el.scrollWidth,
        }));
        if (width >= 390)
          expect(size.width).toBeGreaterThanOrEqual(size.content);
        else expect(size.width).toBe(0);
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('a late model font restores the complete label in the same slot without jitter', async () => {
  const station = fixture.replace("name:'OpenCode'", "name:'Station'");
  const { browser, page, errors } = await scrollBrowserFixture(
    station,
    [],
    {},
    serveStationFonts,
  );
  try {
    const trigger = page.getByTestId('run-setup-trigger');
    await trigger.waitFor();
    await page.setViewportSize({ width: 1440, height: 844 });
    await page.evaluate(() =>
      Reflect.get(window, 'setStart')({ model: 'Mini' }),
    );
    await page.addStyleTag({
      content: `
      .start-composer__run > .start-composer__chips { flex: none; width: 210px; }
      .composer-run-control__model { font-family: LateModel, monospace; font-size: 18px; }
    `,
    });
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    const slot = page.locator('.start-composer__run > .start-composer__chips');
    const visible = () =>
      trigger
        .locator('.composer-run-control__label > :visible')
        .allTextContents();
    expect(await visible()).toEqual(['Station', ' · Mini']);
    const edge = Math.floor((await trigger.boundingBox())!.width) - 1;
    await slot.evaluate((node, width) => {
      node.style.width = width + 'px';
    }, edge);
    await settled(page);
    expect(await visible()).toEqual(['Station']);
    expect(await trigger.getAttribute('aria-label')).toBe('Station · Mini');
    const before = await slot.boundingBox();
    await page.evaluate(async () => {
      const font = new FontFace('LateModel', 'url(/fonts/dm-sans-latin.woff2)');
      document.fonts.add(font);
      await document.fonts.load('18px LateModel');
      await document.fonts.ready;
    });
    await settled(page);
    expect(await slot.boundingBox()).toEqual(before);
    expect(await visible()).toEqual(['Station', ' · Mini']);
    const final = await trigger.boundingBox();
    expect(final!.width).toBeLessThanOrEqual(edge);
    for (let frame = 0; frame < 4; frame++) {
      await settled(page);
      expect(await trigger.boundingBox()).toEqual(final);
      expect(await visible()).toEqual(['Station', ' · Mini']);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

for (const theme of ['dark', 'light'] as const)
  test(`(${theme}) one control row at every width; the Agent leads and the model gives way first`, async () => {
    const { browser, page, errors } = await scrollBrowserFixture(fixture);
    try {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      await page.getByRole('button', { name: 'Dictate message' }).waitFor();
      const show = async (
        name: keyof typeof NAMES,
        width: (typeof WIDTHS)[number],
        marked = false,
      ) => {
        await page.setViewportSize({ width, height: 844 });
        await page.evaluate(
          (start) =>
            (
              window as unknown as { setStart: (start: unknown) => void }
            ).setStart(start),
          { model: NAMES[name].label, marked },
        );
        await settled(page);
        return readBar(page);
      };
      for (const name of Object.keys(NAMES) as Array<keyof typeof NAMES>)
        for (const width of WIDTHS) {
          const at = `${name} name, ${width}px ${theme}`;
          const bar = await show(name, width);
          await page.screenshot({
            path: `${ROW_OUT}/${name}-${width}-${theme}.png`,
          });

          // One row: the bar is one control high, and the tools, Agent &
          // model and Start share its centre line, in that order, with Start
          // at the trailing edge.
          expect(bar.actions.height, at).toBe(44);
          expect(bar.tools.height, at).toBe(44);
          expect(bar.setup.middle, at).toBeCloseTo(bar.tools.middle, 0);
          expect(bar.start.middle, at).toBeCloseTo(bar.tools.middle, 0);
          expect(bar.tools.left, at).toBeCloseTo(bar.inner.left, 0);
          expect(bar.tools.right, at).toBeLessThanOrEqual(bar.setup.left);
          // Narrow bars keep four pixels between targets.
          expect(bar.start.left - bar.setup.right, at).toBeCloseTo(
            width <= 390 ? 4 : 8,
            0,
          );
          expect(bar.start.right, at).toBeCloseTo(bar.inner.right, 0);

          // Nothing leaves the frame or overlaps, and Start keeps its word.
          for (const control of bar.controls) {
            expect(control.left, at).toBeGreaterThanOrEqual(
              bar.inner.left - 0.5,
            );
            expect(control.right, at).toBeLessThanOrEqual(
              bar.inner.right + 0.5,
            );
          }
          expect(bar.overlap, at).toBe(false);
          expect(bar.scroll, at).toBeLessThanOrEqual(width);
          expect(bar.startText, at).toBe('Start');
          expect(bar.startCut, at).toBe(false);

          // The model appears only beside a complete Agent name.
          expect(bar.agent.text, at).toBe('OpenCode');
          expect(bar.model.text, at).toBe(` · ${NAMES[name].shown}`);
          if (bar.model.shown) {
            expect(bar.agent.shown, at).toBe(true);
          }
          expect(bar.agent.cut, at).toBe(false);
          expect(bar.model.cut, at).toBe(false);
          if (bar.model.shown)
            expect(bar.model.middle, at).toBeCloseTo(bar.agent.middle, 0);
          // Alone, the Agent's name has the caret right behind it.
          if (bar.agent.shown && !bar.model.shown)
            expect(bar.caret.left - bar.agent.right, at).toBeLessThanOrEqual(
              12,
            );
          const whole = bar.model.shown && !bar.model.cut;
          if (width === 1440) expect(whole, at).toBe(true);
          // The marks and the caret stay, inside the control, in every step.
          expect(bar.marks.width, at).toBe(24);
          expect(bar.marks.left, at).toBeGreaterThanOrEqual(bar.setup.left);
          expect(bar.caret.width, at).toBe(14);
          expect(bar.caret.left, at).toBeGreaterThanOrEqual(bar.marks.right);
          expect(bar.caret.right, at).toBeLessThanOrEqual(bar.setup.right);

          // The whole label stays in the accessible name and the tooltip.
          expect(bar.name, at).toBe(`OpenCode · ${NAMES[name].label}`);
          expect(bar.title, at).toBe(bar.name);
          if (width < 1440)
            for (const target of [bar.setup, bar.start]) {
              expect(target.height, at).toBeGreaterThanOrEqual(44);
              expect(target.width, at).toBeGreaterThanOrEqual(44);
            }
        }

      // A second engine's mark and the Full access badge stay in every
      // step. Two marks keep the row from 360px up; at 320px they may take
      // it, and nothing leaves the frame either way.
      for (const width of WIDTHS) {
        const at = `two marks and Full access, ${width}px ${theme}`;
        const bar = await show('route', width, true);
        await page.screenshot({
          path: `${ROW_OUT}/marked-${width}-${theme}.png`,
        });
        if (width >= 360) expect(bar.actions.height, at).toBe(44);
        expect(bar.start.middle, at).toBeCloseTo(bar.setup.middle, 0);
        expect(bar.start.right, at).toBeCloseTo(bar.inner.right, 0);
        for (const control of bar.controls) {
          expect(control.left, at).toBeGreaterThanOrEqual(bar.inner.left - 0.5);
          expect(control.right, at).toBeLessThanOrEqual(bar.inner.right + 0.5);
        }
        expect(bar.overlap, at).toBe(false);
        expect(bar.name, at).toBe(
          'OpenCode · zai-coding-plan/GLM-5.4; Full access',
        );
        // The two marks and badge must not squeeze either name into a fragment.
        expect(bar.agent.cut, at).toBe(false);
        expect(bar.model.cut, at).toBe(false);
        expect(bar.engineMark, at).not.toBeNull();
        expect(bar.engineMark!.width, at).toBe(16);
        expect(bar.engineMark!.right, at).toBeLessThanOrEqual(bar.caret.left);
        expect(bar.safety, at).not.toBeNull();
        expect(bar.safety!.width, at).toBeGreaterThan(0);
        expect(bar.safety!.ink, at).toBe(bar.caution);
        expect(bar.safety!.left, at).toBeGreaterThanOrEqual(bar.setup.left);
        expect(bar.safety!.right, at).toBeLessThanOrEqual(bar.setup.right);
      }

      // Reaching the marks-and-caret control from the keyboard shows its ring.
      await show('route', 360);
      const setup = page.getByTestId('run-setup-trigger');
      await page.getByRole('textbox').focus();
      for (let step = 0; step < 8; step += 1) {
        await page.keyboard.press('Tab');
        if (await setup.evaluate((element) => element.matches(':focus'))) break;
      }
      expect(
        await setup.evaluate((element) => {
          const style = getComputedStyle(element);
          return {
            focused: element.matches(':focus-visible'),
            style: style.outlineStyle,
            width: Number.parseFloat(style.outlineWidth),
          };
        }),
      ).toEqual({ focused: true, style: 'solid', width: 2 });
      await page.screenshot({
        path: `${ROW_OUT}/route-360-${theme}-focus.png`,
      });
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });

for (const theme of ['dark', 'light'] as const)
  test(`(${theme}) a tidy bar, with where the chat runs under the box`, async () => {
    const { browser, page, errors } = await scrollBrowserFixture(fixture);
    try {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      const box = async (selector: string): Promise<Box> => {
        const found = await page.locator(selector).first().boundingBox();
        expect(found, selector).not.toBeNull();
        return found!;
      };
      const workspace = page.getByRole('button', { name: /^Workspace,/ });
      for (const width of [360, 390, 525, 1440]) {
        const at = `${width}px ${theme}`;
        await page.setViewportSize({ width, height: 844 });
        await page.getByRole('button', { name: 'Dictate message' }).waitFor();
        await settled(page);
        const found = {
          field: await box('.start-composer__box'),
          actions: await box('.start-composer__actions'),
          tools: await box('.start-composer__tools'),
          setup: await box('[data-testid="run-setup-trigger"]'),
          start: await box('.start-composer__start'),
          location: await box('.start-composer__location'),
          station: await box('.start-composer__station'),
          workspace: (await workspace.boundingBox())!,
          folder: (await page
            .locator('.start-composer__folder')
            .last()
            .boundingBox())!,
        };
        await page.screenshot({ path: `${OUT}/${width}-${theme}.png` });

        // The tools are one line at the leading edge; Agent & model sits
        // against Start, which ends the row, on one centre line.
        expect(found.tools.height, at).toBe(44);
        expect(found.tools.x, at).toBeCloseTo(found.actions.x, 0);
        expect(middle(found.start), at).toBeCloseTo(middle(found.setup), 0);
        expect(right(found.start), at).toBeCloseTo(right(found.actions), 0);
        expect(found.start.x - right(found.setup), at).toBeCloseTo(
          width <= 390 ? 4 : 8,
          0,
        );
        expect(found.actions.height, at).toBe(44);
        expect(middle(found.setup), at).toBeCloseTo(middle(found.tools), 0);
        expect(right(found.tools), at).toBeLessThanOrEqual(found.setup.x);

        // Where it runs is the box's last line, under the bar.
        expect(found.workspace.y, at).toBeGreaterThanOrEqual(
          found.actions.y + found.actions.height,
        );
        expect(
          found.location.y + found.location.height,
          at,
        ).toBeLessThanOrEqual(found.field.y + found.field.height);
        expect(right(found.workspace), at).toBeLessThanOrEqual(
          right(found.location) + 0.5,
        );
        // One row of compact pickers: the Station, the workspace choice and
        // the folder read in one size, weight and ink, and the two choices
        // are the same bare picker with the same caret.
        const row = await page.evaluate(() => {
          const location = document.querySelector('.start-composer__location')!;
          const field = document.querySelector('.start-composer__input')!;
          const edge = (element: Element) => {
            const style = getComputedStyle(element);
            return (
              element.getBoundingClientRect().left +
              Number.parseFloat(style.borderLeftWidth) +
              Number.parseFloat(style.paddingLeft)
            );
          };
          const items = [...location.children].map((item) => {
            const style = getComputedStyle(item);
            const box = item.getBoundingClientRect();
            const words =
              item.querySelector('span span') ??
              item.querySelector('span') ??
              item;
            const caret = item.querySelector('.choice-caret');
            const text = document.createRange();
            text.selectNodeContents(words);
            return {
              name: item.className,
              type: [style.fontSize, style.fontWeight, style.color].join(' '),
              box: [style.borderTopColor, style.backgroundColor].join(' '),
              top: box.top,
              middle: box.top + box.height / 2,
              baseline: text.getBoundingClientRect().bottom,
              height: box.height,
              edge: edge(item),
              cut: words.scrollWidth > words.clientWidth,
              caret: caret
                ? [
                    caret.getBoundingClientRect().width,
                    getComputedStyle(caret).color,
                  ].join(' ')
                : null,
            };
          });
          const button = location.querySelector(
            'button.start-composer__workspace',
          )!;
          const picker = button.getBoundingClientRect();
          return {
            items,
            fieldEdge: edge(field),
            bottom: location.getBoundingClientRect().bottom,
            pressed: [2, picker.width / 2, picker.width - 2].every((x) =>
              button.contains(
                document.elementFromPoint(
                  picker.left + x,
                  picker.top + picker.height / 2,
                ),
              ),
            ),
          };
        });
        const [station, ...rest] = row.items;
        const [choice] = rest;
        expect(row.items, at).toHaveLength(3);
        for (const item of rest) expect(item.type, at).toBe(station.type);
        expect(Number.parseFloat(station.type), at).toBeLessThan(16);
        expect(choice.box, at).toBe(station.box);
        expect(choice.height, at).toBe(station.height);
        expect(station.caret, at).not.toBeNull();
        expect(choice.caret, at).toBe(station.caret);
        // The two choices keep their words whole at every width.
        expect(station.cut, at).toBe(false);
        expect(choice.cut, at).toBe(false);
        // The last line has room under its words, also when it is the folder's.
        expect(
          row.bottom - Math.max(...row.items.map(({ baseline }) => baseline)),
          at,
        ).toBeGreaterThanOrEqual(5);
        // Items that share a line share its centre, and every line starts on
        // the field's own text edge.
        const lines = new Map<number, typeof row.items>();
        for (const item of row.items) {
          const line = [...lines.keys()].find(
            (top) => Math.abs(top - item.middle) < 22,
          );
          lines.set(line ?? item.middle, [
            ...(lines.get(line ?? item.middle) ?? []),
            item,
          ]);
        }
        for (const [centre, items] of lines) {
          for (const item of items) {
            expect(item.middle, `${item.name} ${at}`).toBeCloseTo(centre, 0);
            // And their words sit on one line of text, to the pixel.
            expect(item.baseline, `${item.name} ${at}`).toBe(items[0].baseline);
          }
          expect(items[0].edge, `${items[0].name} ${at}`).toBeCloseTo(
            row.fieldEdge,
            0,
          );
        }
        // 525px and up fit all three on one line; a phone needs two. Where the
        // line breaks depends on the names and the font.
        expect(lines.size, at).toBe(width >= 525 ? 1 : 2);
        expect(right(found.folder), at).toBeLessThanOrEqual(
          right(found.location) + 0.5,
        );
        // The words, caret and both edges of the picker take the press.
        expect(row.pressed, at).toBe(true);

        // Nothing overlaps or leaves the composer, and the page does not
        // scroll sideways.
        const layout = await page.evaluate(() => {
          const form = document.querySelector('.start-composer')!;
          const controls = [...form.querySelectorAll('button, select')]
            .filter((control) => control.getClientRects().length > 0)
            .map((control) => control.getBoundingClientRect());
          return {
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
            outside: controls.some(
              (control) =>
                control.left < 0 || control.right > window.innerWidth,
            ),
            scroll: document.documentElement.scrollWidth,
          };
        });
        expect(layout.overlap, at).toBe(false);
        expect(layout.outside, at).toBe(false);
        expect(layout.scroll, at).toBeLessThanOrEqual(width);

        if (width < 1440)
          for (const [name, target] of Object.entries({
            setup: found.setup,
            start: found.start,
            station: found.station,
            workspace: found.workspace,
          })) {
            expect(target.height, `${name} ${at}`).toBeGreaterThanOrEqual(44);
            expect(target.width, `${name} ${at}`).toBeGreaterThanOrEqual(44);
          }
      }

      // The choice still works from where it sits, and reaching it from the
      // keyboard shows a focus ring.
      await page.setViewportSize({ width: 390, height: 844 });
      const folder = page.getByText('kontourai/station', { exact: true });
      await folder.waitFor();
      await workspace.press('ArrowDown');
      await page
        .getByRole('menuitemradio', { name: 'The folder', checked: true })
        .waitFor();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await folder.waitFor({ state: 'detached' });
      // The picker's words follow the choice.
      expect(
        await page
          .locator('.start-composer__workspace > span:first-child')
          .textContent(),
      ).toBe('Separate copy');
      expect((await box('.start-composer__actions')).height).toBe(44);
      await page.getByRole('textbox').focus();
      for (let step = 0; step < 10; step += 1) {
        await page.keyboard.press('Tab');
        if (await workspace.evaluate((element) => element.matches(':focus')))
          break;
      }
      // The workspace button draws the same ring as the neighbouring picker.
      const ring = await workspace.evaluate((element) => {
        const style = getComputedStyle(
          element.closest('.start-composer__workspace')!,
        );
        return {
          focused: element.matches(':focus-visible'),
          style: style.outlineStyle,
          width: Number.parseFloat(style.outlineWidth),
        };
      });
      expect(ring).toEqual({ focused: true, style: 'solid', width: 2 });
      await page.getByRole('textbox').focus();
      expect(
        await workspace.evaluate(
          (element) =>
            getComputedStyle(element.closest('.start-composer__workspace')!)
              .outlineStyle,
        ),
      ).toBe('none');
      await workspace.focus();
      await page.screenshot({ path: `${OUT}/390-${theme}-worktree-focus.png` });

      await workspace.click();
      await page
        .getByRole('menuitemradio', { name: 'Separate copy', checked: true })
        .waitFor();
      await page.keyboard.press('Escape');
      await page
        .getByRole('menuitemradio', { name: 'Separate copy' })
        .waitFor({ state: 'detached' });
      expect(
        await workspace.evaluate((button) => button === document.activeElement),
      ).toBe(true);

      // Why there is no separate copy is read whole, however narrow.
      const noCopies = 'Separate copies don’t work with jj yet.';
      await page.evaluate(
        (reason) =>
          (
            window as unknown as { setNoCopies(reason: string): void }
          ).setNoCopies(reason),
        noCopies,
      );
      const reason = page.getByText(noCopies);
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        const cut = await reason.evaluate((element) => ({
          hidden: element.scrollWidth - element.clientWidth,
          past: element.getBoundingClientRect().right - window.innerWidth,
        }));
        expect(cut.hidden, `${width}`).toBeLessThanOrEqual(0);
        expect(cut.past, `${width}`).toBeLessThanOrEqual(0);
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });

// Home with no project: no workspace choice, and the folder is a help "i". The
// Station and the "i" are one line at every width.
const helpFixture = fixture
  .replace(
    "project={{status: 'ready', label: 'Station', isGlobal: false, folder: 'Runs in kontourai/station'}}",
    "project={{status: 'ready', label: 'No project', isGlobal: true, folder: 'Chats without a project run in your home folder.', folderIsHelp: true}}",
  )
  .replace(
    'workspace={{mode, onChange: setMode, unavailableReason: noCopies}}',
    '',
  )
  .replace(
    "useState({model: 'zai-coding-plan/GLM-5.4', marked: false})",
    "useState({model: 'Default (recommended)', marked: false})",
  );

test('Home says where a chat runs on one line, and a phone gives the names more room', async () => {
  expect(helpFixture).toContain('folderIsHelp: true');
  expect(helpFixture).not.toContain('workspace={{mode');
  const { browser, page, errors } = await scrollBrowserFixture(helpFixture);
  try {
    for (const width of [320, 360, 390, 412, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await page.getByRole('button', { name: 'Dictate message' }).waitFor();
      await settled(page);
      const row = await page.evaluate(() => {
        const rect = (selector: string) => {
          const box = document.querySelector(selector)!.getBoundingClientRect();
          return { top: box.top, bottom: box.bottom, width: box.width };
        };
        const measure = () => ({
          station: rect('.start-composer__location .start-composer__station'),
          tip: rect('.start-composer__location .info-tip'),
          room: rect('.start-composer__chips').width,
          separation:
            document
              .querySelector('[data-testid="run-setup-trigger"]')!
              .getBoundingClientRect().left -
            document
              .querySelector('.start-composer__tools')!
              .getBoundingClientRect().right,
          tool: rect('.start-composer__tools button').width,
          inside:
            document
              .querySelector('.start-composer__start')!
              .getBoundingClientRect().right <=
            document
              .querySelector('.start-composer__box')!
              .getBoundingClientRect().right,
          lines: document.querySelector('.start-composer__location')!
            .textContent,
        });
        const mouse = measure();
        document
          .querySelector('.start-composer')!
          .setAttribute('data-coarse-pointer', 'true');
        const touch = measure();
        document
          .querySelector('.start-composer')!
          .removeAttribute('data-coarse-pointer');
        return { mouse, touch };
      });
      const at = `${width}px`;
      for (const { station, tip, inside, lines } of [row.mouse, row.touch]) {
        expect(station.top, at).toBeLessThan(tip.bottom);
        expect(station.bottom, at).toBeGreaterThan(tip.top);
        // The bar above names the model; this line does not say it again.
        expect(lines, at).not.toContain('Default (recommended)');
        expect(inside, at).toBe(true);
      }
      // The mouse bar already uses the tighter gaps. Touch keeps the
      // extra room up to the tools, without covering their targets.
      expect(row.touch.separation, at).toBeGreaterThanOrEqual(0);
      if (width === 390)
        expect(row.touch.room - row.mouse.room, at).toBeGreaterThanOrEqual(12);
      expect(row.touch.tool, at).toBeGreaterThanOrEqual(44);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

// Where the Agent's name leaves the model no room, the effort goes with it:
// alone it would say nothing. The control's own name keeps all three.
const ownFixture = fixture.replace(
  'agent: start.claude ? claude : opencode,',
  "agent: {slug: 'own-agent', name: start.own ?? 'Writer'}, effortLabel: start.effort,",
);

test("the model leaves the agent's name together with its effort, and the control still names both", async () => {
  expect(ownFixture).toContain('own-agent');
  const { browser, page, errors } = await scrollBrowserFixture(ownFixture);
  try {
    await page.getByRole('button', { name: 'Dictate message' }).waitFor();
    const seen = { beside: 0, gone: 0, effort: 0 };
    for (const start of [
      { own: 'Claude Code', model: 'Default', effort: 'High' },
      { own: 'Writer', model: 'o3', effort: 'High' },
      { own: 'Release notes writer', model: 'llama3.2:3b', effort: 'High' },
    ])
      for (let width = 320; width <= 860; width += 20) {
        await page.setViewportSize({ width, height: 844 });
        await page.evaluate(
          (next) =>
            (
              window as unknown as { setStart: (start: unknown) => void }
            ).setStart(next),
          { ...start, marked: false },
        );
        await settled(page);
        await page.waitForTimeout(60);
        const read = await page.evaluate(() => {
          const label = document.querySelector('.composer-run-control__label')!;
          const line = label.getBoundingClientRect();
          const shows = (part: string) => {
            const box = label
              .querySelector(`.composer-run-control__${part}`)
              ?.getBoundingClientRect();
            return Boolean(
              box &&
                box.width > 0 &&
                line.width > 0 &&
                box.top < line.bottom - 2,
            );
          };
          const position = (part: string) =>
            label
              .querySelector(`.composer-run-control__${part}`)!
              .getBoundingClientRect();
          const agent = position('agent');
          const model = position('model');
          return {
            agent: shows('agent'),
            model: shows('model'),
            effort: shows('effort'),
            inOrder:
              Math.abs(agent.top - model.top) < 1 &&
              agent.right <= model.left &&
              model.left < position('effort').left,
            name: document
              .querySelector('[data-testid="run-setup-trigger"]')!
              .getAttribute('aria-label'),
          };
        });
        const at = `${start.own}, ${width}px: ${JSON.stringify(read)}`;
        expect(read.name, at).toBe(`${start.own} · ${start.model} · High`);
        if (read.model) {
          seen.beside += 1;
          expect(read.agent, at).toBe(true);
          if (read.effort) {
            seen.effort += 1;
            expect(read.inOrder, at).toBe(true);
          }
        } else {
          seen.gone += 1;
          expect(read.effort, at).toBe(false);
        }
        if ([380, 420, 520, 860].includes(width))
          await page.screenshot({
            path: `${OUT}/${width}-${start.own.replaceAll(' ', '-')}.png`,
          });
      }
    // Every case was met, or the sweep proves nothing.
    expect(seen.beside).toBeGreaterThan(0);
    expect(seen.effort).toBeGreaterThan(0);
    expect(seen.gone).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
