import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from '../../../__tests__/scroll-browser-fixture';

test.each([390, 1440])(
  'the guide menu keeps actions reachable and prepares a request at %ipx',
  async (width) => {
    const css = resolveCssImports(resolve('src-ui/src/index.css'));
    const { page, browser, errors } = await scrollBrowserFixture(
      `
 import './src-ui/src/components/control-surfaces.css';
 import {RoomComposer} from './src-ui/src/components/room/RoomComposer';
 import {useState} from 'react';
 import {createRoot} from 'react-dom/client';
 import TaskGuideActions from './src-ui/src/components/build-guide/TaskGuideActions';
 const style=document.createElement('style');
 style.textContent=${JSON.stringify(css)};
 document.head.append(style);
 function Composer() {
   const [draft, setDraft]=useState('');
   return <RoomComposer id="task" label="Message the Task" placeholder="Message the Task" value={draft}
     onValueChange={setDraft} onSend={()=>{throw Error('Unexpected send')}} canSend={!!draft} sendLabel="Send"
     tools={<TaskGuideActions taskId="abc" taskCreatedAt="2026-12-01" projectSlug="demo" draft={draft} onAdd={setDraft} />} />;
 }
 createRoot(document.getElementById('root')).render(<Composer />);
 `,
      [],
      {
        viewport: { width, height: 844 },
        hasTouch: width === 390,
        isMobile: width === 390,
      },
    );
    try {
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        expect(errors).toEqual([]);
        const trigger = page.getByRole('button', {
          name: 'Build guide',
          exact: true,
        });
        await trigger.click({ timeout: 3000 });
        if (width === 390)
          expect((await trigger.boundingBox())!.height).toBeGreaterThanOrEqual(
            44,
          );
        const action = page.getByRole('menuitem', { name: 'Coordinate work' });
        await action.waitFor({ timeout: 3000 });
        const bounds = (await action.boundingBox())!;
        expect(bounds.x).toBeGreaterThanOrEqual(0);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
        if (width === 390) expect(bounds.height).toBeGreaterThanOrEqual(44);
        if (process.env.STATION_GUIDE_SCREENSHOTS)
          await page.screenshot({
            path: resolve(
              process.env.STATION_GUIDE_SCREENSHOTS,
              `station-guide-${width}-${theme}.png`,
            ),
          });
        await action.click({ timeout: 3000 });
        expect(await page.getByRole('textbox').inputValue()).toContain(
          'independent assignments',
        );
        await page.getByRole('textbox').fill('');
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);
