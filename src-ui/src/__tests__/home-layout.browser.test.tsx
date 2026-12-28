import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

/**
 * Where Home's parts stand, by its real sheets in Chromium: the message box
 * keeps its place whatever is in it, and the frame before the board has the
 * board's heights. The whole page is in `tests/home-dashboard.spec.ts`.
 */
const entryCss = resolveCssImports(resolve('src-ui/src/index.css'));

const fixture = `
  import {createRoot} from 'react-dom/client';
  import {useState} from 'react';
  import {StartComposer} from './src-ui/src/components/chat-start/StartComposer';
  import {HomeBoardFrame} from './src-ui/src/views/home/HomeBoardFrame';
  import {HomeHeading} from './src-ui/src/views/home/dashboard/HomeListCard';
  import './src-ui/src/views/HomeView.css';
  import './src-ui/src/views/home/dashboard/HomeBoard.css';
  const entry = document.createElement('style');
  entry.textContent = ${JSON.stringify(entryCss)};
  document.head.prepend(entry);
  const noop = () => {};
  const rooms = {needs: 0, elsewhere: 0, working: 1, finished: 1, projects: 2};
  function Home() {
    const [newcomer, setNewcomer] = useState(true);
    window.setNewcomer = setNewcomer;
    return <section className="home-view">
      <div className="home-view__start start-line">
        {/* As in HomeStartComposer: it hides the box while the dock has it. */}
        <div hidden={false}>
          <StartComposer
            rest="line"
            compact
            prompt=""
            onPromptChange={noop}
            suggestion={newcomer ? <span /> : undefined}
            agent={{status: 'ready', needsSetup: false, label: 'Codex', modelLabel: 'GPT 5.3 Codex'}}
            project={{status: 'ready', label: 'No project', isGlobal: true}}
            onOpenAgents={noop}
            onOpenModel={noop}
            onOpenProject={noop}
            canStart={false}
            pending={false}
            onStart={noop}
          />
        </div>
      </div>
      <div className="home-view__dash">
        <HomeBoardFrame rooms={rooms} none={false} charts={[]} />
        <div className="home-board">
          <section className="home-board__finished" data-empty>
            <HomeHeading id="finished" title="Finished" notice={<p>Nothing new</p>} />
          </section>
        </div>
      </div>
    </section>;
  }
  createRoot(document.getElementById('root')).render(<Home />);
`;

test('the box stays clear of the page, a list without a row keeps one height, and a phone says "Nothing new"', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture);
  try {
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
