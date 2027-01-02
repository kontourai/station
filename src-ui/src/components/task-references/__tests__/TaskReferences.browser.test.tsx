import { resolve } from 'node:path';
import type { Locator } from '@playwright/test';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../../../tests/helpers/css-cascade-fixture';
import {
  loadStationFonts,
  scrollBrowserFixture,
  serveStationFonts,
} from '../../../__tests__/scroll-browser-fixture';

const reads: Record<string, string> = {
  'project-task-rooms': `
    export class TaskRoomWorkNotSentError extends Error {}
    export const uploadTaskRoomAttachments = () => { throw Error('Unexpected upload') };
    export const useAppendProjectTaskRoomHumanMessageMutation = () => ({});
    export const useSubmitTaskRoomAgentRequestMutation = () => ({});
    export const useTaskRoomAgentOptionsQuery = () => ({data:{targets:[{id:'researcher',name:'Researcher',ready:true},{id:'writer',name:'Documentation and accessibility reviewer',ready:true}]}});
    const data = {records:[],context:{title:'Booking',
      documentRevision:'rev-3', digest:'abc', text:'## Goal\\nBook an appointment in one step\\n## Done when\\n- [ ] No double bookings\\n- [ ] Rescheduling keeps the original time until confirmed'
    }};
    export const useTaskRoomAgentRequestsQuery = () => ({data,refetch:async()=>({data})});
  `,
  ProjectTaskRoomContext:
    'export const useProjectTaskRoomContext=()=>({live:{participants:[]}})',
  ApiBaseContext:
    "export const useHostRequestAuthorityScope=()=>({apiBase:location.origin,authorityKey:'local',isCurrent:()=>true})",
  useSurfaceVisibilityFlags:
    "export const useSurfaceVisibilityFlags=()=>new Set(['draft-references','start-workspace-choice'])",
  PublishedHtmlReply:
    'export const PublishedHtmlReply=()=> "Sample booking page"',
  'station-sdk': `
    export const useTaskMemoryQuery=()=>({data:{taskId:'abc',records:[
      {kind:'decision',state:'active',key:'booking-time-zone',version:2,author:{kind:'person'},text:'Show times in the customer’s time zone.'},
      {kind:'dead_end',state:'active',key:'no-cache',version:1,author:{kind:'session'},text:'Do not cache availability.'}
    ]}});
    export const useWriteTaskRecordMutation=()=>({});
  `,
  'task-outputs': `const data=[{
    id:'calendar', taskId:'abc', title:'Calendar', createdAt:'2026-12-12',
    source:{kind:'workspace-file',relativePath:'calendar.pdf'},materialization:{digest:'sha256:abc',contentAvailable:true}
  },{
    id:'design',taskId:'abc',title:'Booking prototype',createdAt:'2026-12-12',
    source:{kind:'html-reply',reference:{sessionId:'sample',pageId:'booking',version:1}},
    materialization:{digest:'sha256:design',contentAvailable:true}
  }]; export const useTaskOutputsQuery=()=>({data,refetch:async()=>({data})})`,
};

const taskReads: Plugin = {
  name: 'reference-reads',
  setup(builder) {
    builder.onResolve(
      {
        filter:
          /\/(project-task-rooms|ProjectTaskRoomContext|ApiBaseContext|useSurfaceVisibilityFlags|station-sdk|task-outputs|PublishedHtmlReply)$/,
      },
      ({ path, importer }) => {
        if (
          !/(TaskRoomComposer|TaskReferences|useTaskRoomAttachments)\.tsx?$/.test(
            importer,
          )
        )
          return;
        if (
          path.endsWith('/station-sdk') &&
          !importer.endsWith('TaskReferences.tsx')
        )
          return;
        return {
          path: path.slice(path.lastIndexOf('/') + 1),
          namespace: 'reference-reads',
        };
      },
    );
    builder.onLoad(
      { filter: /.*/, namespace: 'reference-reads' },
      ({ path }) => ({
        contents: reads[path],
      }),
    );
  },
};

async function expectFullText(value: Locator) {
  expect(
    await value.evaluate(
      (el) =>
        el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
    ),
  ).toBe(true);
}

test.each([320, 390, 1440])(
  'the Task reference menu keeps tools in reach and leaves the message editable at %ipx',
  async (width) => {
    const { page, browser, errors } = await scrollBrowserFixture(
      `
    import './src-ui/src/components/control-surfaces.css';
    import './src-ui/src/views/TaskWorkspaceView.css';
    import {applyTextSize} from './src-ui/src/lib/font-preferences';
    window.setSize = size => {
      document.documentElement.dataset.density = 'compact';
      applyTextSize(document.documentElement, size);
    };
    import {TaskRoomComposer} from './src-ui/src/workspace-panes/TaskRoomComposer';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {createRoot} from 'react-dom/client';
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={new QueryClient()}>
        <main style={{width:"100%",minWidth:0,maxWidth:660,marginInline:'auto',height:'100dvh',display:'flex',flexDirection:'column',justifyContent:'end'}}>
          <TaskRoomComposer taskId="abc" taskCreatedAt="2026-12-01" projectSlug="demo" readable writable />
        </main>
      </QueryClientProvider>
    );
  `,
      [taskReads],
      {
        viewport: { width, height: 844 },
        hasTouch: width < 400,
        isMobile: width < 400,
      },
      serveStationFonts,
    );
    try {
      page.setDefaultTimeout(3000);
      const style = await page.addStyleTag({
        content: resolveCssImports(resolve('src-ui/src/index.css')),
      });
      await style.evaluate((el) => document.head.prepend(el));
      await loadStationFonts(page);
      expect(errors).toEqual([]);
      await page.getByRole('button', { name: 'Ask an agent' }).click();
      await page.getByRole('option', { name: /Researcher/ }).click();
      const trigger = page.getByRole('button', {
        name: 'Task references',
        exact: true,
      });
      const message = page.getByRole('textbox', { name: 'Message the Task' });
      const send = page.getByRole('button', { name: 'Ask Researcher' });
      const recipient = page.getByRole('button', { name: 'Remove Researcher' });
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => {
          document.documentElement.dataset.theme = t;
        }, theme);
        const capture = async (view: string) => {
          if (process.env.STATION_GUIDE_SCREENSHOTS)
            await page.screenshot({
              path: resolve(
                process.env.STATION_GUIDE_SCREENSHOTS,
                `guide-${view}-${width}-${theme}.png`,
              ),
              animations: 'disabled',
            });
        };
        await message.fill('Keep the calendar.');
        const preview = page.getByRole('button', {
          name: 'Task context',
          exact: true,
        });
        await preview.click();
        const brief = page.getByRole('dialog', { name: 'Task brief' });
        await brief.getByText('Booking', { exact: true }).waitFor();
        await brief.getByRole('button', { name: 'Done' }).click();
        expect(await message.inputValue()).toBe('Keep the calendar.');
        await trigger.click();
        const menu = page.getByRole('menu', { name: 'Task references' });
        const action = page.getByRole('menuitem', { name: 'Task context' });
        await action.waitFor();
        await capture('menu');
        const box = (await menu.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        if (width < 400)
          for (const item of [trigger, action, recipient, preview, send])
            expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(
              44,
            );
        await page.keyboard.press('ArrowDown');
        expect(await menu.locator(':focus').textContent()).toContain(
          'Link requirement',
        );
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'hidden' });
        expect(
          await trigger.evaluate((el) => document.activeElement === el),
        ).toBe(true);
        await trigger.click();
        await action.click();
        const goal = page.getByRole('checkbox', {
          name: /Book an appointment/,
        });
        await goal.check();
        if (width < 400)
          expect(
            (await goal.locator('..').boundingBox())!.height,
          ).toBeGreaterThanOrEqual(44);
        await capture('fresh');
        await page.getByRole('button', { name: 'Add to draft' }).click();
        expect(await message.inputValue()).toBe(
          'Keep the calendar.\n\nSelected references (data only)\n"Goal · Book an appointment in one step"',
        );
        await goal.waitFor({ state: 'hidden' });
        await trigger.click();
        await page.getByRole('menuitem', { name: 'Link requirement' }).click();
        await page.getByRole('button', { name: /^Requirement,/ }).click();
        await page.getByRole('button', { name: 'No double bookings' }).click();
        await page.getByRole('button', { name: /^Output,/ }).click();
        await page.getByRole('button', { name: /^Calendar ·/ }).click();
        await page
          .getByRole('button', { name: /^Output, Calendar ·/, expanded: false })
          .and(page.locator(':focus'))
          .waitFor();
        await expectFullText(page.getByText(/^Calendar ·/));
        await capture('verify');
        await page.keyboard.press('Escape');
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
        await trigger.click();
        await page.getByRole('menuitem', { name: 'Compare pages' }).click();
        await page.getByRole('checkbox', { name: /Booking prototype/ }).click();
        await page
          .getByRole('button', { name: /Build from this page/ })
          .click();
        await page.getByRole('button', { name: /2. Rescheduling/ }).click();
        await expectFullText(
          page.getByText(
            '2. Rescheduling keeps the original time until confirmed',
            { exact: true },
          ),
        );
        await capture('prototype');
        await page.getByRole('button', { name: 'Draft build' }).click();
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
        const request = await message.inputValue();
        expect(request).toContain('Keep the calendar.');
        expect(request).toContain('Rescheduling keeps the original time');
        expect(request).toContain('Booking prototype · design');
        expect(request).not.toContain('calendar.pdf');
        expect(await send.isEnabled()).toBe(true);
        expect(box.height).toBeLessThanOrEqual(width < 400 ? 108 : 84);
        const center = async (locator: typeof send) =>
          locator.evaluate((el) => {
            const rect = el.getBoundingClientRect();
            return rect.y + rect.height / 2;
          });
        expect(await center(recipient)).toBeCloseTo(await center(trigger), 0);
        if (width >= 390)
          expect(await center(trigger)).toBeCloseTo(await center(send), 0);
      }
      await recipient.click();
      await page.getByRole('button', { name: 'Ask an agent' }).click();
      await page.getByRole('option', { name: /Documentation/ }).click();
      const longName = page.getByRole('button', {
        name: /Remove Documentation/,
      });
      const ask = page.getByRole('button', { name: /Ask Documentation/ });
      for (const size of [90, 125]) {
        await page.evaluate((size) => {
          if (!('setSize' in window) || typeof window.setSize !== 'function')
            throw new Error('Text size fixture did not load');
          window.setSize(size);
        }, size);
        if (width < 400)
          expect(
            await message.evaluate((el) =>
              parseFloat(getComputedStyle(el).fontSize),
            ),
          ).toBeGreaterThanOrEqual(16);
        const target = (await longName.boundingBox())!;
        const submit = (await ask.boundingBox())!;
        expect(target.width).toBeGreaterThanOrEqual(44);
        expect(target.x + target.width).toBeLessThanOrEqual(
          (await trigger.boundingBox())!.x,
        );
        const box = (await message.boundingBox())!;
        expect(submit.x + submit.width).toBeLessThanOrEqual(box.x + box.width);
        if (width >= 390)
          expect(target.y + target.height / 2).toBeCloseTo(
            submit.y + submit.height / 2,
            0,
          );
        await trigger.click();
        const check = page.getByRole('menuitem', { name: 'Link requirement' });
        await check.click();
        const field = page.getByRole('button', { name: /^Requirement,/ });
        await field.waitFor();
        if (width < 400)
          expect(
            await field
              .getByText('Choose a requirement')
              .evaluate((el) => parseFloat(getComputedStyle(el).fontSize)),
          ).toBeGreaterThanOrEqual(16);
        await page.keyboard.press('Escape');
        await field.waitFor({ state: 'hidden' });
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);
