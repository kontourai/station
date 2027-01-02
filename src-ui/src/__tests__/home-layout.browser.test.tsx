import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  fixtureRequestScope,
  scrollBrowserFixture,
  serveStationFonts,
} from './scroll-browser-fixture';

/**
 * Where Home's parts stand, by its real sheets in Chromium: the message box
 * keeps its place whatever is in it, and the frame before the board has the
 * board's heights. The whole page is in `tests/home-dashboard.spec.ts`.
 */
const entryCss = resolveCssImports(resolve('src-ui/src/index.css'));

const fixture = `
  import {createRoot} from 'react-dom/client';
  import {useRef, useState} from 'react';
  import {StartSuggestion} from './src-ui/src/components/home/StartSuggestion';
  import {HomeProjects} from './src-ui/src/views/home/dashboard/HomeProjects';
  import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {ChatSetupHelper} from './src-ui/src/components/chat-start/ChatSetupHelper';
  import {StartComposer} from './src-ui/src/components/chat-start/StartComposer';
  import {HomeBoardFrame} from './src-ui/src/views/home/HomeBoardFrame';
  import {HomeHeading} from './src-ui/src/views/home/dashboard/HomeListCard';
  import './src-ui/src/views/HomeView.css';
  import './src-ui/src/views/home/dashboard/HomeBoard.css';
  const entry = document.createElement('style');
  entry.textContent = ${JSON.stringify(entryCss)};
  document.head.prepend(entry);
  const noop = () => {};
  const codex = {slug:'codex', name:'Codex', engineId:'codex', available:false,
    unavailableReason:'Codex is not installed.', unavailableFix:{kind:'unknown'}};
  const rooms = {needs: 0, elsewhere: 0, working: 1, finished: 1, projects: 2};
  function Home() {
    const [newcomer, setNewcomer] = useState(true);
    const [more, setMore] = useState();
    const [projects, setProjects] = useState(false);
    const [prompt, setPrompt] = useState('');
    const field = useRef(null);
    window.showProjects = () => setProjects(true);
    const rows = [
      {slug:'demo', name:'Demo Project'},
      {slug:'site', name:'Website', tasks:{open:2},
        last:{kind:'chat', id:'welcome', title:'Review the new page', updatedAt:1}},
    ];
    window.setNewcomer = setNewcomer;
    window.setMore = setMore;
    return <section className="home-view">
      <div className="home-view__start start-line">
        {/* As in HomeStartComposer: it hides the box while the dock has it. */}
        <div hidden={false}>
          <StartComposer
            rest="line"
            compact
            prompt={prompt}
            textareaRef={field}
            placeholder="What would you like to do?"
            onPromptChange={setPrompt}
            suggestion={newcomer && <StartSuggestion newcomer={{workItems:[]}} ready={!more}
              place="home" field={field} draft={{read:()=>prompt, set:setPrompt, subscribe:()=>noop}} />}
            agent={{status: 'ready', needsSetup: more === 'card', agent: codex, modelLabel: 'GPT 5.3 Codex'}}
            project={{status: 'ready', label: 'No project', isGlobal: true}}
            onOpenAgents={noop}
            onOpenModel={noop}
            onOpenProject={noop}
            canStart={false}
            pending={false}
            onStart={noop}
            atRest={more === 'card' ? 'Codex isn’t available' : more && 'A rather long engine name isn’t available'}
            note={more === 'card' ? 'Codex isn’t available right now.' : more && 'A rather long engine name isn’t available right now. Choose another one.'}
          >
            {more === 'card' && <ChatSetupHelper agents={[codex]} connections={[]} busy={false}
              onRepair={noop} onSetup={noop} onModels={noop} onCheck={noop} />}
          </StartComposer>
        </div>
      </div>
      <div className="home-view__dash">
        {projects ? <NavigationProvider><div className="home-board">
          <HomeProjects rows={rows} room={2} expected={2} fit={{limit:2}}
            tasks={{data:[]}} model={{projects:rows,continueWork:noop}} now={60001} />
        </div></NavigationProvider> : <HomeBoardFrame rooms={rooms} none={false} charts={[]} />}
        <div className="home-board">
          <section className="home-board__finished" data-empty>
            <HomeHeading id="finished" title="Finished" notice={<p>Nothing new</p>} />
          </section>
        </div>
      </div>
    </section>;
  }
  const client = new QueryClient({defaultOptions:{queries:{retry:false,enabled:false}}});
  createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><Home /></QueryClientProvider>);
`;

test('the box stays clear of the page, a list without a row keeps one height, and a phone says "Nothing new"', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  try {
    expect(errors).toEqual([]);
    const box = async (selector: string) =>
      (await page.locator(selector).first().boundingBox())!;
    const bottom = async (selector: string) => {
      const { y, height } = await box(selector);
      return y + height;
    };
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      for (const newcomer of [true, false]) {
        await page.evaluate(
          (value) =>
            (
              window as unknown as { setNewcomer: (value: boolean) => void }
            ).setNewcomer(value),
          newcomer,
        );
        const form = page.locator('.start-composer');
        await expect
          .poll(async () => (await form.getAttribute('data-new')) !== null)
          .toBe(newcomer);
        const gap =
          (await box('.home-frame .home-board__heading')).y -
          (await bottom('.start-composer'));
        expect(gap, `${width}, ${newcomer}`).toBeGreaterThan(8);
      }
      const notice = page.getByText('Nothing new');
      expect(await notice.isVisible(), `${width}`).toBe(true);
      expect(
        await notice.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
    }
    // Whatever the box has to say, at rest it is as high as ever, and nothing
    // on the page moves when that comes, goes, or is opened.
    const heading = '.home-frame .home-board__heading';
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const seen = new Set<string>();
      for (const more of [undefined, 'note', 'card', undefined]) {
        await page.evaluate(
          (value) =>
            (
              window as unknown as { setMore: (value?: string) => void }
            ).setMore(value),
          more,
        );
        const words = page.getByRole('button', { name: /isn’t available/ });
        await expect.poll(() => words.count()).toBe(more ? 1 : 0);
        const at = async () =>
          `${(await box('.start-composer')).height} ${(await box(heading)).y}`;
        seen.add(await at());
        expect((await box(heading)).y).toBeGreaterThan(
          await bottom('.start-composer'),
        );
        if (!more) continue;
        const row = await box('.start-composer__box');
        const said = (await words.boundingBox())!;
        expect(said.y).toBeGreaterThanOrEqual(row.y);
        expect(said.y + said.height).toBeLessThanOrEqual(row.y + row.height);
        expect(said.height).toBeGreaterThanOrEqual(44);
        const before = (await box(heading)).y;
        // It leads to the whole sentence, and not into the field.
        await words.click();
        await expect
          .poll(() => page.locator('.start-composer[data-open]').count())
          .toBe(1);
        expect(
          await page.getByText(/isn’t available right now/).isVisible(),
        ).toBe(true);
        expect(await page.evaluate(() => document.activeElement?.tagName)).toBe(
          'BUTTON',
        );
        expect((await box(heading)).y, `${width}, ${more}`).toBe(before);
        await page.mouse.click(2, 890);
        await expect
          .poll(() => page.locator('.start-composer[data-open]').count())
          .toBe(0);
      }
      expect([...seen], `${width}`).toHaveLength(1);
    }
    // Beside two lists the empty card ends where the lower one does.
    expect(await bottom('.home-frame .home-board__needs')).toBeCloseTo(
      await bottom('.home-frame .home-board__finished'),
      0,
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

test('Home keeps the full selection accessible and setup actions reachable above a phone keyboard', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture,
    [],
    { hasTouch: true, isMobile: true },
    serveStationFonts,
  );
  try {
    expect(errors).toEqual([]);
    await page.getByRole('textbox').waitFor();
    await page.evaluate(async () => {
      for (const font of ['400 13px "DM Sans"', '500 13px "Hanken Grotesk"']) {
        if (!(await document.fonts.load(font)).length) throw Error(font);
      }
      await document.fonts.ready;
      Reflect.get(window, 'setNewcomer')(false);
      Reflect.get(window, 'setMore')('card');
    });
    await page.getByRole('button', { name: /isn’t available/ }).tap();
    const setup = page.getByRole('region', { name: 'Set up an engine' });
    await setup.waitFor();
    const trigger = page.getByTestId('run-setup-trigger');
    const model = trigger.locator('.composer-run-control__model');
    for (const width of [390, 320, 360, 844, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 400 });
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
          window.scrollTo(0, 0);
        }, theme);
        await page.screenshot({
          path: `.kontourai/home-setup/${width}-${theme}.png`,
          animations: 'disabled',
        });
        const at = `${width} ${theme}`;
        expect(await trigger.getAttribute('aria-label'), at).toContain(
          'Codex · GPT 5.3 Codex',
        );
        const start = page.getByRole('button', { name: 'Start', exact: true });
        const target = await start.boundingBox();
        expect(target?.width, at).toBeGreaterThanOrEqual(44);
        expect(target?.height, at).toBeGreaterThanOrEqual(44);
        const visible = await trigger
          .locator('.composer-run-control__label > :visible')
          .allTextContents();
        expect(visible, at).toEqual(
          width < 390 ? ['Codex'] : ['Codex', ' · GPT 5.3 Codex'],
        );
        expect(await model.isVisible(), at).toBe(width >= 390);
        const fit = await trigger
          .locator('.composer-run-control__label')
          .evaluate((node) => {
            const line = node.getBoundingClientRect();
            return [...node.children].every((child) => {
              const box = child.getBoundingClientRect();
              return (
                !box.width ||
                (box.top >= line.top &&
                  box.bottom <= line.bottom + 1 &&
                  box.left >= line.left &&
                  box.right <= line.right &&
                  child.scrollWidth <= child.clientWidth)
              );
            });
          });
        expect.soft(fit, at).toBe(true);
        const actions = setup.locator('button,summary');
        expect(await actions.count()).toBe(5);
        for (const action of await actions.all()) {
          await action.scrollIntoViewIfNeeded();
          const size = await action.evaluate((node) => {
            const { width, height, left, top } = node.getBoundingClientRect();
            return {
              width,
              height,
              hit: node.contains(
                document.elementFromPoint(left + width / 2, top + height / 2),
              ),
            };
          });
          const name = `${at} ${await action.textContent()}`;
          expect.soft(size.width, name).toBeGreaterThanOrEqual(44);
          expect.soft(size.height, name).toBeGreaterThanOrEqual(44);
          expect.soft(size.hit, name).toBe(true);
        }
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('Home gives the field, suggestion, Project, Tasks and last work separate touch targets', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture,
    [fixtureRequestScope],
    { hasTouch: true, isMobile: true },
    serveStationFonts,
  );
  try {
    expect(errors).toEqual([]);
    const field = page.getByRole('textbox');
    const text = 'Plan a small app for this weekend';
    const job = page.getByRole('button', { name: `Try: ${text}`, exact: true });
    await job.waitFor();
    await page.evaluate(async () => {
      Reflect.get(window, 'showProjects')();
      await document.fonts.ready;
    });
    const project = page.getByRole('link', { name: 'Demo Project' });
    const tasks = page.getByRole('link', { name: 'No Tasks open' });
    await tasks.waitFor();
    await page.addScriptTag({
      path: resolve('node_modules/axe-core/axe.min.js'),
    });
    const audit = await job.evaluate(async (node) => {
      const axe = Reflect.get(window, 'axe') as typeof import('axe-core');
      const { passes, violations } = await axe.run(node, {
        runOnly: ['label-content-name-mismatch', 'button-name'],
      });
      return {
        passed: passes.map((rule) => rule.id),
        violations: violations.map((rule) => rule.id),
      };
    });
    expect(audit.violations).toEqual([]);
    expect(audit.passed).toContain('button-name');
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        await page.screenshot({
          path: `.kontourai/home-targets/${width}-${theme}.png`,
          animations: 'disabled',
        });
        const at = `${width} ${theme}`;
        const targets = page.locator(
          'textarea, .start-suggestion, .home-projects__row :is(a, button)',
        );
        expect(await targets.count(), at).toBe(7);
        const missed = await targets.evaluateAll((nodes) =>
          nodes
            .filter((node) => {
              const { left, top, width, height } = node.getBoundingClientRect();
              return (
                width < 44 ||
                height < 44 ||
                [1, height / 2, height - 1].some(
                  (y) =>
                    !node.contains(
                      document.elementFromPoint(left + width / 2, top + y),
                    ),
                )
              );
            })
            .map((node) => node.outerHTML),
        );
        expect(missed, at).toEqual([]);
        expect(
          await job
            .locator('span')
            .first()
            .evaluate((node) => node.scrollWidth <= node.clientWidth),
          at,
        ).toBe(true);
        const input = (await field.boundingBox())!;
        const button = (await job.boundingBox())!;
        expect(
          input.y + input.height <= button.y ||
            input.x + input.width <= button.x,
          at,
        ).toBe(true);
      }
    }
    await page.setViewportSize({ width: 320, height: 844 });
    await page.evaluate(() => {
      const root = document.documentElement;
      root.dataset.density = 'compact';
      root.style.setProperty('--st-font-scale', '1.25');
    });
    await page.screenshot({
      path: '.kontourai/home-targets/320-compact.png',
      animations: 'disabled',
    });
    expect(
      await job.evaluate(
        (node) =>
          node.scrollHeight <= node.clientHeight &&
          node.scrollWidth <= node.clientWidth,
      ),
    ).toBe(true);
    await page.evaluate(() => {
      const root = document.documentElement;
      delete root.dataset.density;
      root.style.removeProperty('--st-font-scale');
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await project.tap();
    await expect
      .poll(() => new URL(page.url()).pathname)
      .toBe('/projects/demo');
    await tasks.tap();
    await expect
      .poll(() => new URL(page.url()).pathname)
      .toBe('/projects/demo/layouts/tasks');
    const before = (await project.boundingBox())!.y;
    await field.tap();
    await page.locator('.start-composer[data-open]').waitFor();
    expect(await field.inputValue()).toBe('');
    await job.tap();
    await expect.poll(() => field.inputValue()).toBe(text);
    expect(
      await field.evaluate((node) => document.activeElement === node),
    ).toBe(true);
    expect((await project.boundingBox())!.y).toBe(before);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
