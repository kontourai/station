/**
 * The new-chat composer's bar is one row at every width: attach, voice and
 * More at the leading edge, then Agent & model against Start at the trailing
 * edge. Agent & model gives its width up instead of taking a second row. A
 * `route/model` label reads as its model; a name that still does not fit
 * ends in an ellipsis, never narrower than seven digit widths (a shorter name
 * shows wherever it fits whole); below that the control is its marks and
 * caret, as the reply composer's is on a phone. The
 * control's accessible name and tooltip keep the whole label, and where the
 * control does not show the whole name the line under the box does.
 *
 * Where the chat runs (the Station, the checkout or worktree, the folder) is
 * under the box. The workspace choice used to sit in the bar, where on a
 * phone it took a row of its own, pushed Start to a third and left the model
 * name six letters.
 *
 * That line is one row of compact pickers: the Station and the workspace
 * choice are the same bare picker with the same caret, and the folder is
 * plain words in their size and ink. The workspace choice used to be a
 * bordered pill in a phone field's 16px beside 13px text. Its select keeps
 * that size, which is what stops a phone zooming the page on focus, and is
 * see-through over the picker's own words.
 *
 * The real StartComposer and stylesheets in Chromium, in the dock draft's
 * frame. 525px is a large phone's CSS width.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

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
  // The app's order: the entry sheets first, component sheets after.
  const entry = document.createElement('style');
  entry.textContent = ${JSON.stringify(css)};
  document.head.append(entry);
  const client = new QueryClient({defaultOptions:{queries:{retry:false,enabled:false}}});
  const noop = () => {};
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
    return <div className="new-chat-modal new-chat-draft" style={{display:'flex',flexDirection:'column',height:'100vh'}}>
      <StartComposer
        layout="draft"
        prompt=""
        onPromptChange={noop}
        agent={{status: 'ready', needsSetup: false, agent: opencode, modelLabel: start.model, ...(start.marked ? marked : {})}}
        modelRow={start.marked ? fullAccess : undefined}
        project={{status: 'ready', label: 'Station', isGlobal: false, folder: 'Runs in kontourai/station'}}
        onOpenAgents={noop}
        onOpenModel={noop}
        onOpenProject={noop}
        onClearProject={noop}
        workspace={{mode, onChange: setMode}}
        stationControl={
          <button type="button" className="choice-trigger start-composer__station" aria-haspopup="dialog" aria-label="Runs on brian-media. Choose where this work runs">
            <MonitorGlyph className="start-composer__station-mark" /><span>Runs on brian-media</span><ArrowDownGlyph className="choice-caret" />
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

/**
 * The line under the box names the model once React has rendered what the
 * control's size observer reported, which can take more than two frames. A case
 * that expects the line there, or gone, waits for that; its own assertions report a
 * line that never gets there.
 */
const settled = async (
  page: import('@playwright/test').Page,
  named?: boolean,
) => {
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
  if (named === undefined) return;
  await page
    .waitForFunction(
      (expected) =>
        [...document.querySelector('.start-composer__location')!.children].some(
          (item) => item.textContent?.startsWith('Uses '),
        ) === expected,
      named,
      { timeout: 5_000 },
    )
    .catch(() => undefined);
};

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
    // Seven digit widths in the label's own font: the least of a name shown.
    const line = rect(one('.composer-run-control__label'));
    // What the name leaves no room for wraps onto a line the label clips.
    const shows = (element: Element) => {
      const box = rect(element);
      return box.width > 0 && line.width > 0 && box.top < line.bottom - 2;
    };
    const agent = one('.composer-run-control__agent');
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;width:7ch';
    model.parentElement!.append(probe);
    const least = probe.getBoundingClientRect().width;
    probe.remove();
    const controls = [...one('.start-composer__bar').querySelectorAll('button')]
      .filter((control) => control.getClientRects().length > 0)
      .map(rect);
    const named = [...one('.start-composer__location').children].find((item) =>
      item.textContent?.startsWith('Uses '),
    );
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
      agent: {
        text: agent.textContent,
        shown: shows(agent),
        width: rect(agent).width,
        cut: agent.scrollWidth > agent.clientWidth,
      },
      model: {
        text: model.textContent,
        shown: shows(model),
        width: rect(model).width,
        cut: model.scrollWidth > model.clientWidth,
        least,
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
      named: named
        ? {
            text: named.textContent,
            title: named.getAttribute('title'),
            shown: named.getClientRects().length > 0,
            whole: named.scrollWidth <= named.clientWidth,
          }
        : null,
      scroll: document.documentElement.scrollWidth,
    };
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
        // The location line follows the control's label a frame later.
        await settled(page);
        await page.waitForTimeout(60);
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
          // The row's gap is 8px; a 320px phone tightens it to 4px.
          expect(bar.start.left - bar.setup.right, at).toBeCloseTo(
            width === 320 ? 4 : 8,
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

          // The Agent leads. The model stands beside it only where the
          // whole of the Agent's name does; it is the one that gives way.
          expect(bar.agent.text, at).toBe('OpenCode');
          expect(bar.model.text, at).toBe(` · ${NAMES[name].shown}`);
          if (bar.model.shown) {
            expect(bar.agent.shown, at).toBe(true);
            expect(bar.agent.cut, at).toBe(false);
          }
          if (bar.agent.shown && bar.agent.cut)
            expect(bar.agent.width, at).toBeGreaterThanOrEqual(
              bar.model.least - 0.5,
            );
          const whole = bar.model.shown && !bar.model.cut;
          if (width === 1440) expect(whole, at).toBe(true);
          // The marks and the caret stay, inside the control, in every step.
          expect(bar.marks.width, at).toBe(24);
          expect(bar.marks.left, at).toBeGreaterThanOrEqual(bar.setup.left);
          expect(bar.caret.width, at).toBe(14);
          expect(bar.caret.left, at).toBeGreaterThanOrEqual(bar.marks.right);
          expect(bar.caret.right, at).toBeLessThanOrEqual(bar.setup.right);

          // The whole label stays in the accessible name and the tooltip,
          // and the line under the box names a model the control cut.
          expect(bar.name, at).toBe(`OpenCode · ${NAMES[name].label}`);
          expect(bar.title, at).toBe(bar.name);
          // Whether 40 characters fit a 360px phone's line depends on the
          // system font (they do on macOS, not on Linux CI), so the long
          // name's line is held to whole only where every font fits it, and
          // to cut where none does; its title carries the name either way.
          const lineWhole =
            name !== 'long'
              ? true
              : width >= 390
                ? true
                : width <= 320
                  ? false
                  : undefined;
          const { whole: readsWhole, ...named } = bar.named ?? {
            whole: undefined,
          };
          expect(bar.named === null ? null : named, at).toEqual(
            whole
              ? null
              : {
                  text: `Uses ${NAMES[name].shown}`,
                  title: NAMES[name].label,
                  shown: true,
                },
          );
          if (!whole && lineWhole !== undefined)
            expect(
              readsWhole,
              `${at}: the line under the box reads whole`,
            ).toBe(lineWhole);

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
        // The Agent's name in front of both marks and the badge is whole or
        // gone, never cut below its least width.
        if (bar.agent.shown && bar.agent.cut)
          expect(bar.agent.width, at).toBeGreaterThanOrEqual(
            bar.model.least - 0.5,
          );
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
      const workspace = page.getByRole('combobox', { name: 'Workspace' });
      for (const width of [360, 390, 525, 1440]) {
        const at = `${width}px ${theme}`;
        await page.setViewportSize({ width, height: 844 });
        await page.getByRole('button', { name: 'Dictate message' }).waitFor();
        // The location line follows the control's label a frame later.
        // Whether it is there at 390 and 525px depends on the system font.
        await settled(
          page,
          width === 360 ? true : width === 1440 ? false : undefined,
        );
        if (width === 390 || width === 525) await page.waitForTimeout(60);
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
        expect(found.start.x - right(found.setup), at).toBeCloseTo(8, 0);
        expect(found.actions.height, at).toBe(44);
        expect(middle(found.setup), at).toBeCloseTo(middle(found.tools), 0);
        expect(right(found.tools), at).toBeLessThanOrEqual(found.setup.x);

        // Where it runs is under the box, not in the bar.
        expect(found.workspace.y, at).toBeGreaterThanOrEqual(
          found.field.y + found.field.height,
        );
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
            const words = item.querySelector('span') ?? item;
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
          const select = location.querySelector('select')!;
          const picker = select
            .closest('.start-composer__workspace')!
            .getBoundingClientRect();
          const control = select.getBoundingClientRect();
          return {
            items,
            fieldEdge: edge(field),
            select: {
              fontSize: Number.parseFloat(getComputedStyle(select).fontSize),
              fills:
                Math.abs(control.width - picker.width) <= 2 &&
                Math.abs(control.height - picker.height) <= 2,
              // A press on the picker's words reaches the control.
              pressed: select.contains(
                document.elementFromPoint(
                  picker.left + picker.width / 2,
                  picker.top + picker.height / 2,
                ),
              ),
            },
          };
        });
        // Where the Agent's name leaves no room for the model's, the line
        // names the model, beside the Station.
        const named = row.items.length === 4;
        if (width === 360) expect(named, at).toBe(true);
        if (width === 1440) expect(named, at).toBe(false);
        const [station, ...rest] = row.items;
        const [choice, folder] = rest.slice(-2);
        expect(row.items, at).toHaveLength(named ? 4 : 3);
        for (const item of rest) expect(item.type, at).toBe(station.type);
        if (named) expect(rest[0].middle, at).toBe(station.middle);
        expect(Number.parseFloat(station.type), at).toBeLessThan(16);
        expect(choice.box, at).toBe(station.box);
        expect(choice.height, at).toBe(station.height);
        expect(station.caret, at).not.toBeNull();
        expect(choice.caret, at).toBe(station.caret);
        // The two choices keep their words whole at every width.
        expect(station.cut, at).toBe(false);
        expect(choice.cut, at).toBe(false);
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
        // 525px and up fit all three on one line; a 390px phone keeps the
        // two choices together. The model's name takes the choice's place
        // beside the Station.
        if (!named) expect(lines.size, at).toBe(width >= 525 ? 1 : 2);
        else expect(lines.size, at).toBeLessThanOrEqual(2);
        if (width === 390)
          expect(choice.middle, at).toBe((named ? folder : station).middle);
        if (width === 360) expect(choice.middle, at).toBe(folder.middle);
        expect(right(found.folder), at).toBeLessThanOrEqual(
          right(found.location) + 0.5,
        );
        // The select is the whole picker, and on a phone it keeps the size
        // that does not zoom the page when it takes focus.
        expect(row.select.fills, at).toBe(true);
        expect(row.select.pressed, at).toBe(true);
        if (width < 1440)
          expect(row.select.fontSize, at).toBeGreaterThanOrEqual(16);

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
      await workspace.selectOption({ label: 'New worktree' });
      await page.getByText('Runs in a new worktree').waitFor();
      // The picker's words follow the choice.
      expect(
        await page
          .locator('.start-composer__workspace > span:first-child')
          .textContent(),
      ).toBe('New worktree');
      expect((await box('.start-composer__actions')).height).toBe(44);
      await page.getByRole('textbox').focus();
      for (let step = 0; step < 10; step += 1) {
        await page.keyboard.press('Tab');
        if (await workspace.evaluate((element) => element.matches(':focus')))
          break;
      }
      // The select is see-through, so the picker draws its ring.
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
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });

// Home with no project: no workspace choice, and the folder is a help "i"
// right after the model's name. The name wraps in its own box rather than
// sending the "i" to a line of its own (seen at 1080px-wide Android: "Runs on
// …  Uses Default (recommended)" then a lone "i").
const helpFixture = fixture
  .replace(
    "project={{status: 'ready', label: 'Station', isGlobal: false, folder: 'Runs in kontourai/station'}}",
    "project={{status: 'ready', label: 'No project', isGlobal: true, folder: 'Chats without a project run in your home folder.', folderIsHelp: true}}",
  )
  .replace('workspace={{mode, onChange: setMode}}', '')
  .replace(
    "useState({model: 'zai-coding-plan/GLM-5.4', marked: false})",
    "useState({model: 'Default (recommended)', marked: false})",
  );

test('the folder\'s "i" stays on the model\'s line at phone widths', async () => {
  expect(helpFixture).toContain('folderIsHelp: true');
  expect(helpFixture).not.toContain('workspace={{mode');
  const { browser, page, errors } = await scrollBrowserFixture(helpFixture);
  try {
    // Every width a phone can be: the lone "i" shows only where the Station
    // and the name share a line and the "i" no longer fits after them.
    let crowded = 0;
    const widths = [...Array.from({ length: 51 }, (_, i) => 320 + i * 4), 1440];
    for (const width of widths) {
      await page.setViewportSize({ width, height: 844 });
      await page.getByRole('button', { name: 'Dictate message' }).waitFor();
      await settled(page);
      const row = await page.evaluate(() => {
        const location = document.querySelector('.start-composer__location')!;
        const box = (selector: string) => {
          const found = location.querySelector(selector);
          if (!found) return null;
          const rect = found.getBoundingClientRect();
          return {
            top: rect.top,
            bottom: rect.bottom,
            left: rect.left,
            right: rect.right,
          };
        };
        return {
          model: box('.start-composer__model'),
          tip: box('.info-tip'),
          station: box('.start-composer__station'),
        };
      });
      const at = `${width}px`;
      expect(row.tip, at).not.toBeNull();
      if (width % 40 === 0)
        await page.screenshot({ path: `${OUT}/${width}-folder-help.png` });
      if (!row.model) continue; // Wide enough that the bar shows the name.
      if (
        row.station &&
        row.station.top < row.model.bottom &&
        row.station.bottom > row.model.top
      )
        crowded += 1;
      // The "i" shares a line with the name: their boxes overlap vertically.
      expect(row.tip!.top, at).toBeLessThan(row.model.bottom);
      expect(row.tip!.bottom, at).toBeGreaterThan(row.model.top);
      // And it follows the name, not the row's far edge.
      expect(row.tip!.left - row.model.right, at).toBeLessThan(24);
    }
    // Some widths put the Station and the name on one line with the "i"
    // after them, or the sweep never reached the case it guards.
    expect(crowded).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

// Whatever of the model and effort the Agent's name leaves no room for is said
// under the box, at every width.
const ownFixture = fixture.replace(
  'agent: opencode,',
  "agent: {slug: 'own-agent', name: start.own ?? 'Writer'}, effortLabel: start.effort,",
);

test("beside the agent's name, the model and effort that do not fit are named under the box", async () => {
  expect(ownFixture).toContain('own-agent');
  const { browser, page, errors } = await scrollBrowserFixture(ownFixture);
  try {
    await page.getByRole('button', { name: 'Dictate message' }).waitFor();
    const seen = { beside: 0, under: 0 };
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
          return {
            agent: shows('agent'),
            model: shows('model'),
            effort: shows('effort'),
            under:
              document.querySelector('.start-composer__model')?.textContent ??
              '',
          };
        });
        const at = `${start.own}, ${width}px: ${JSON.stringify(read)}`;
        if (read.model) {
          seen.beside += 1;
          expect(read.agent, at).toBe(true);
        } else {
          seen.under += 1;
          expect(read.under, at).toBe(`Uses ${start.model} · High`);
        }
        if (width === 390)
          await page.screenshot({
            path: `${OUT}/390-${start.own.replaceAll(' ', '-')}.png`,
          });
      }
    // Both cases were met, or the sweep proves nothing.
    expect(seen.beside).toBeGreaterThan(0);
    expect(seen.under).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
