import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

test.each([320, 390])(
  'the question and actions fit at %ipx with large text',
  async (width) => {
    const height = width === 320 ? 568 : 844;
    const { browser, page, errors } = await scrollBrowserFixture(
      `
      import './src-ui/src/components/control-surfaces.css';
      import {createRoot} from 'react-dom/client';
      import {applyTextSize} from './src-ui/src/lib/font-preferences';
      import {InputRequestCard} from './src-ui/src/components/chat/InputRequestCard';
      import {claudeInputRequest} from './src-server/providers/adapters/harness-questions';
      import {inputRequestFromMcpElicitation} from '@kontourai/station-shared/mcp-elicitation';
      const server = inputRequestFromMcpElicitation('Trail Maps', {
        message:'Choose a map for the report.',
        requestedSchema:{type:'object',properties:{
          map:{type:'string',title:'Map',enum:['Terrain','Streets']},
          day:{type:'string',title:'Map date',format:'date'},
        },required:['map','day']},
      });
      const climbs = {
        header:'Climbs', question:'Should climbs under 5 m count?',
        options:[{label:'Count them all'}, {label:'Only count climbs of 5 m or more'}],
      };
      const longer = {
        header:'Elevation', question:'When the trail dips briefly before it climbs again, how should the elevation chart group those two climbs?',
        options:[
          {label:'Combine them if the descent is less than 5 m and the trail starts climbing again within 100 m'},
          {label:'Keep the climbs separate'},
        ],
      };
      const distance = {
        header:'Distance', question:'Which distance should the chart use?',
        options:[{label:'The full route'}, {label:'Uphill sections only'}],
      };
      const root=createRoot(document.getElementById('root'));
      window.answers=[];
      window.showRound = (scene) => root.render(
        <main style={{padding:'var(--k-space-3)'}}>
          <InputRequestCard key={scene} form={scene==='server' ? server : claudeInputRequest({questions:scene==='multiple'?[climbs,distance]:[scene==='long'?longer:climbs]})}
            onRespond={async action=>window.answers.push(action)}/>
        </main>
      );
      applyTextSize(document.documentElement,125);
      window.showRound('single');
      `,
      [],
      { viewport: { width, height }, isMobile: true, hasTouch: true },
    );
    try {
      page.setDefaultTimeout(5000);
      const styles = await page.addStyleTag({
        content: resolveCssImports(resolve('src-ui/src/index.css')),
      });
      await styles.evaluate((el) => document.head.prepend(el));
      const sheet = page.getByRole('dialog');
      const button = (name: string) =>
        page.getByRole('button', { name, exact: true });
      const send = button('Send');
      const capture = async (scene: string) => {
        for (const theme of ['light', 'dark']) {
          await page.evaluate((value) => {
            document.documentElement.dataset.theme = value;
          }, theme);
          const bounds = await send.boundingBox();
          expect(bounds).not.toBeNull();
          // Chromium can report 43.999969 for a 44px control.
          expect(bounds!.height).toBeGreaterThanOrEqual(43.99);
          expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(height);
          expect(
            await sheet.evaluate((el) =>
              [
                el,
                ...el.querySelectorAll(
                  'form, .request-sheet__body, .request-sheet__actions',
                ),
              ].every((node) => node.scrollWidth <= node.clientWidth),
            ),
          ).toBe(true);
          await send.tap({ trial: true });
          if (process.env.STATION_GUIDE_SCREENSHOTS)
            await page.screenshot({
              path: resolve(
                process.env.STATION_GUIDE_SCREENSHOTS,
                `questions-${width}-${scene}-${theme}.png`,
              ),
              animations: 'disabled',
            });
        }
      };
      await button('Answer').tap();
      const chips = sheet.locator('.input-request-card__field-header');
      await sheet.getByRole('radio', { name: 'Count them all' }).waitFor();
      expect(await chips.count()).toBe(0);
      const prompt = sheet.getByRole('group', {
        name: 'Should climbs under 5 m count?',
        exact: true,
      });
      await prompt.waitFor();
      expect(await sheet.getByText(/Share only/).count()).toBe(0);
      await capture('single');
      await button('Decline').tap();
      await page.getByText('Declined', { exact: true }).waitFor();
      await page.evaluate(() => Reflect.get(window, 'showRound')('multiple'));
      await button('Answer').tap();
      await sheet.getByRole('radio', { name: 'The full route' }).waitFor();
      expect(await chips.allTextContents()).toEqual(['Climbs', 'Distance']);
      await capture('multiple');
      const top = (await sheet.boundingBox())!.y;
      const sendTop = (await send.boundingBox())!.y;
      await sheet.getByRole('radio', { name: /Other/ }).first().tap();
      await sheet.getByRole('textbox').fill('Count climbs above 3 m');
      await sheet.getByText(/Share only/).waitFor();
      await capture('typing');
      expect((await sheet.boundingBox())!.y).toBeCloseTo(top, 0);
      expect((await send.boundingBox())!.y).toBeCloseTo(sendTop, 0);
      await sheet.getByRole('radio', { name: 'The full route' }).tap();
      await send.tap();
      await page.getByText('Answered', { exact: true }).waitFor();
      await page.evaluate(() => Reflect.get(window, 'showRound')('long'));
      await button('Answer').tap();
      await sheet.getByRole('radio', { name: /Combine them/ }).waitFor();
      await capture('long');
      await page.keyboard.press('Escape');
      await sheet.waitFor({ state: 'hidden' });
      await page.evaluate(() => Reflect.get(window, 'showRound')('server'));
      await page
        .getByRole('region', { name: 'Trail Maps needs your input' })
        .getByRole('button', { name: 'Answer' })
        .tap();
      await sheet.getByRole('radio', { name: 'Terrain' }).waitFor();
      await sheet
        .getByText(/Share only what you would give Trail Maps directly/)
        .waitFor();
      const day = sheet.getByLabel('Map date', { exact: true });
      await day.scrollIntoViewIfNeeded();
      // The calendar mark must be inside the touch target and let the tap through.
      expect(
        await day.evaluate((input) => {
          const icon = input.parentElement
            ?.querySelector('svg')
            ?.getBoundingClientRect();
          if (!icon?.width || !icon.height) return false;
          return (
            document.elementFromPoint(
              icon.x + icon.width / 2,
              icon.y + icon.height / 2,
            ) === input
          );
        }),
      ).toBe(true);
      await capture('server');
      expect(await page.evaluate(() => Reflect.get(window, 'answers'))).toEqual(
        ['decline', 'accept'],
      );
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  30000,
);
