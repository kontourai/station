import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

test.each(
  [320, 390, 1440].flatMap((width) =>
    ['light', 'dark'].map((theme) => ({ width, theme })),
  ),
)(
  'start a bounded Task handoff and refresh its report at $width px in $theme',
  async ({ width, theme }) => {
    const { browser, page, errors } = await scrollBrowserFixture(
      `
    import './src-ui/src/components/control-surfaces.css';
    import './src-ui/src/views/task-workspace/TaskSupervisionPanel.css';
    import {applyTextSize} from './src-ui/src/lib/font-preferences';
    import {createRoot} from 'react-dom/client';
    import {TaskAway} from './src-ui/src/views/task-workspace/TaskAway';
    document.documentElement.dataset.density='compact';
    applyTextSize(document.documentElement,125);
    const view={intent:null,wakes:[],serverNow:Date.now(),away:{
      questions:[],decisions:['Keep the cart.'],working:true,
      plan:{goal:'Fix checkout',requirements:['Reject invalid payments'],lead:'Checkout fix',coordinator:'a'.repeat(80),revision:'first'}
    }};
    const root = createRoot(document.getElementById('root'));
    const render = intent => root.render(
      <main className="task-supervision-panel" style={{maxWidth:640,margin:'auto'}}>
        <TaskAway view={{...view,intent,wakes:intent?[{generation:1,state:'queued'}]:[]}} busy={false} stale={false} review
          refresh={()=>window.refreshed=true} submit={cmd=>{
            window.submitted=cmd;
            render({state:'active',policy:{maxWakes:cmd.maxWakes,stopAt:view.serverNow+cmd.hours*3600000},
              away:{...view.away.plan,startedAt:view.serverNow,generation:1}});
          }}/>
      </main>
    );
    render(null);
  `,
      [],
      {
        viewport: { width, height: 844 },
        hasTouch: width < 400,
        isMobile: width < 400,
      },
    );
    try {
      page.setDefaultTimeout(4000);
      const style = await page.addStyleTag({
        content: resolveCssImports(resolve('src-ui/src/index.css')),
      });
      await style.evaluate((el) => document.head.prepend(el));
      const start = page.getByRole('button', { name: 'Start handoff' });
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      const next = page.getByRole('button', { name: 'Set limits' });
      await next.waitFor();
      const panel = page.getByRole('region', { name: 'Finish while I’m away' });
      expect(
        await panel.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      expect(await start.count()).toBe(0);
      await next.click();
      expect(
        await page.evaluate(() => document.activeElement?.textContent),
      ).toBe('Follow-up limits');
      await page.getByRole('button', { name: 'Back' }).click();
      await next.click();
      await page.getByRole('button', { name: /Follow up for/ }).click();
      await page.getByText('8 hours', { exact: true }).click();
      await page.getByRole('button', { name: /Maximum follow-ups/ }).click();
      await page.getByText('2 follow-ups', { exact: true }).click();
      await start.focus();
      if (process.env.STATION_GUIDE_SCREENSHOTS)
        await page.screenshot({
          path: resolve(
            process.env.STATION_GUIDE_SCREENSHOTS,
            `away-${width}-${theme}.png`,
          ),
          animations: 'disabled',
          fullPage: true,
        });
      expect(
        await page
          .getByRole('region', { name: 'Finish while I’m away' })
          .evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      const box = await start.boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      if (width < 400) {
        expect(box!.height).toBeGreaterThanOrEqual(44);
        await start.tap();
      } else await page.keyboard.press('Enter');
      expect(
        await page.evaluate(() => Reflect.get(window, 'submitted')),
      ).toEqual({
        action: 'start-away',
        revision: 'first',
        hours: 8,
        maxWakes: 2,
      });
      const refresh = page.getByRole('button', { name: 'Refresh report' });
      await refresh.waitFor();
      const meter = page.getByRole('meter', { name: 'Queued follow-ups' });
      expect(await meter.getAttribute('value')).toBe('1');
      expect(await meter.getAttribute('max')).toBe('2');
      await page.getByRole('button', { name: /Handed off/ }).click();
      await page.getByText('Reject invalid payments').waitFor();
      await page.getByRole('button', { name: /Handed off/ }).click();
      await page.getByRole('button', { name: /Decisions/ }).click();
      await page.getByText('Keep the cart.').waitFor();
      await page.getByRole('button', { name: /Decisions/ }).click();
      for (const button of [
        refresh,
        page.getByRole('button', { name: 'Open plan' }),
        page.getByRole('button', { name: 'Work chats' }),
        page.getByRole('button', { name: 'Open review' }),
        page.getByRole('button', { name: 'Stop follow-ups' }),
      ]) {
        const target = await button.boundingBox();
        expect(target!.x).toBeGreaterThanOrEqual(0);
        expect(target!.x + target!.width).toBeLessThanOrEqual(width);
        if (width < 400) {
          expect(target!.width).toBeGreaterThanOrEqual(44);
          expect(target!.height).toBeGreaterThanOrEqual(44);
        }
      }
      if (width < 400) await refresh.tap();
      else await refresh.press('Enter');
      expect(await page.evaluate(() => Reflect.get(window, 'refreshed'))).toBe(
        true,
      );
      if (process.env.STATION_GUIDE_SCREENSHOTS)
        await page.screenshot({
          path: resolve(
            process.env.STATION_GUIDE_SCREENSHOTS,
            `report-${width}-${theme}.png`,
          ),
          animations: 'disabled',
          fullPage: true,
        });
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);
