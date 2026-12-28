import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from '../../../__tests__/scroll-browser-fixture';

const reads: Record<string, string> = {
  'station-sdk': `
    export const useSkillExperienceSessionQuery=()=>({data:window.stage});
    export const useSkillExperienceInventoryQuery=()=>({});
  `,
  ActiveChatsContext:
    'export const useActiveChatActions=()=>({updateChat:(_,patch)=>window.patch(patch)}); export const useActiveChatSelector=()=>undefined;',
  ApiBaseContext:
    'export const useHostRequestAuthorityScope=()=>({apiBase:location.origin,authorityKey:"local",isCurrent:()=>true})',
  AuthorityPersistenceContext:
    'export const useAuthorityPersistence=()=>({status:"verified",namespace:"test"})',
  useSurfaceVisibilityFlags:
    'export const useSurfaceVisibilityFlags=()=>new Set(["adaptive-skill-questions"])',
  useApprovalAnswering:
    'export const useApprovalAnswering=()=>({input:async (...args)=>window.answers.push(args)})',
  RichExperiencePane:
    'export const RichExperiencePane=()=>{throw Error("Unexpected rich pane")}',
};
const fixture: Plugin = {
  name: 'skill-reads',
  setup(build) {
    build.onResolve({ filter: /./ }, ({ path, importer }) => {
      if (
        !/(SkillExperienceWorkspace|SkillExperiencePanel|InputRequestRequest|useInputRequestConnection)\.tsx?$/.test(
          importer,
        )
      )
        return;
      const name = path.slice(path.lastIndexOf('/') + 1);
      if (Object.hasOwn(reads, name))
        return { path: name, namespace: 'skill-reads' };
    });
    build.onLoad({ filter: /./, namespace: 'skill-reads' }, ({ path }) => ({
      contents: reads[path],
    }));
  },
};

test.each([390, 1440])(
  'guided questions keep the current decision visible at %ipx',
  async (width) => {
    const phone = width === 390;
    const { page, browser, errors } = await scrollBrowserFixture(
      `
    import './src-ui/src/components/control-surfaces.css';
    import {createRoot} from 'react-dom/client';
    import {useState} from 'react';
    import {applyTextSize} from './src-ui/src/lib/font-preferences';
    import {SkillExperienceWorkspace} from './src-ui/src/components/skill-experiences/SkillExperienceWorkspace';
    import {InputRequestRequest} from './src-ui/src/components/chat/InputRequestRequest';
    import {unansweredApprovalRequests} from './src-ui/src/hooks/orchestration/pendingRequestRows';
    import definition from './examples/visual-skill-experience/io.kontourai.station/experiences/stress-test-idea.json';
    window.stage={history:[],current:{threadId:'thread',turnId:'turn',availability:{status:'available'},snapshot:{
      identity:{pluginId:'example',pluginVersion:'1.0.0'},inputs:{idea:'A shared booking calendar'},definition,questionnaireDelivery:'canonical-request'}}};
    const [request]=unansweredApprovalRequests([], [{
      method:'request.opened',provider:'codex',requestType:'approval',eventId:'q',threadId:'thread',turnId:'turn',requestId:'round',
      payload:{inputRequest:{schema:'station.input-request/v1',source:'harness:codex',requester:'Codex',message:'The agent has questions for you',
        body:{kind:'form',fields:[
          {kind:'choice',name:'audience',title:'Who should be able to reschedule?',required:true,options:[
            {value:'all',label:'Everyone with the booking link'},
            {value:'owner',label:'Only the person who booked',description:'They need access to the original confirmation email.'}]},
          {kind:'string',name:'timing',title:'When should rescheduling close?',required:true}
        ]}}}
    }]);
    window.answers=[];
    window.size = n=>{document.documentElement.dataset.density='compact'; applyTextSize(document.documentElement,n)};
    function Chat(){
      const [session,setSession]=useState({id:'chat',attachments:[],currentSessionId:'thread',input:''});
      window.patch=patch=>setSession(prev=>({...prev,...patch}));
      return <main className="chat-dock__content-area" style={{height:'100dvh',width:'100vw',maxWidth:960,marginInline:'auto'}}>
        <SkillExperienceWorkspace session={session}>
          <div className="chat-dock__body">
            <section style={{overflow:'auto',padding:'var(--k-space-3)'}}>
              <InputRequestRequest request={request}/>
            </section>
          </div>
        </SkillExperienceWorkspace>
      </main>
    }
    createRoot(document.getElementById('root')).render(<Chat/>);
  `,
      [fixture],
      { viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone },
    );
    try {
      page.setDefaultTimeout(4000);
      const style = await page.addStyleTag({
        content: resolveCssImports(resolve('src-ui/src/index.css')),
      });
      await style.evaluate((el) => document.head.prepend(el));
      expect(errors).toEqual([]);
      const button = (name: string) =>
        page.getByRole('button', { name, exact: true });
      const mode = page.getByLabel('Presentation');
      const header = page.getByRole('region', { name: 'Visual skill' });
      const toggle = header.locator('[aria-expanded]');
      await mode.waitFor();
      const choice = page.getByRole('radio', { name: /Only the person/ });
      const capture = async (name: string) => {
        if (process.env.STATION_GUIDE_SCREENSHOTS)
          await page.screenshot({
            path: resolve(
              process.env.STATION_GUIDE_SCREENSHOTS,
              `skill-${width}-${name}.png`,
            ),
            animations: 'disabled',
          });
      };
      for (const theme of ['light', 'dark']) {
        await page.evaluate((theme) => {
          document.documentElement.dataset.theme = theme;
        }, theme);
        expect((await header.boundingBox())!.height).toBeLessThanOrEqual(
          phone ? 56 : 48,
        );
        if (phone)
          for (const target of [mode, toggle, button('Answer')])
            expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(
              44,
            );
        await toggle.click();
        await page.getByText('Inputs used for this stage').click();
        await page.getByText('A shared booking calendar').waitFor();
        await page.getByText('Inputs used for this stage').click();
        await toggle.click();
        await mode.selectOption('alongside');
        if (!phone) {
          const panel = (await header.boundingBox())!;
          const form = (await page.getByRole('form').boundingBox())!;
          expect(panel.x + panel.width).toBeLessThanOrEqual(form.x);
        }
        await mode.selectOption('guided');
        if (phone) await button('Answer').click();
        await choice.waitFor();
        await capture(theme);
        if (phone)
          for (const target of [choice, button('Next')])
            expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(
              44,
            );
        if (phone) {
          await choice.tap();
        } else {
          await page.getByRole('radio', { name: /Everyone with/ }).focus();
          await page.keyboard.press('ArrowDown');
          expect(
            await choice.evaluate((el) => el === document.activeElement),
          ).toBe(true);
        }
        expect(await choice.isChecked()).toBe(true);
        await button('Next').click();
        const text = page.getByRole('textbox');
        for (const size of [90, 125]) {
          await page.evaluate((n) => Reflect.get(window, 'size')(n), size);
          if (phone)
            expect(
              await text.evaluate((el) =>
                parseFloat(getComputedStyle(el).fontSize),
              ),
            ).toBeGreaterThanOrEqual(16);
          await text.fill(
            'Until the evening before the original appointment in the local time zone',
          );
          expect(
            await page
              .getByRole('form')
              .evaluate((el) => el.scrollWidth <= el.clientWidth),
          ).toBe(true);
        }
        if (phone) {
          await page.keyboard.press('Escape');
          await button('Answer').click();
        }
        expect(await text.inputValue()).toContain('original appointment');
        await button('Review').click();
        await button('Send').waitFor();
        expect(await choice.isChecked()).toBe(true);
        expect(
          await text.evaluate(
            (el) =>
              el.scrollHeight <= el.clientHeight + 1 &&
              el.scrollWidth <= el.clientWidth,
          ),
        ).toBe(true);
        expect(
          await page
            .getByRole('form')
            .evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
        await capture(`${theme}-review`);
        if (theme === 'light') {
          await button('Back').click();
          await button('Back').click();
          if (phone) await page.keyboard.press('Escape');
        }
      }
      expect(await page.evaluate(() => Reflect.get(window, 'answers'))).toEqual(
        [],
      );
      await button('Send').click();
      await page
        .getByText(phone ? 'Answered' : 'Sent to Codex', { exact: true })
        .waitFor();
      expect(
        await page.evaluate(() => Reflect.get(window, 'answers')),
      ).toMatchObject([
        [
          { threadId: 'thread', requestId: 'round', requestEventId: 'q' },
          'accept',
          {
            audience: 'owner',
            timing: expect.stringContaining('original appointment'),
          },
          { authorityKey: 'local' },
        ],
      ]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  30000,
);
