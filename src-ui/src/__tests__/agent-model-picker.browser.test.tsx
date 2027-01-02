import { resolve } from 'node:path';
import type { Locator } from '@playwright/test';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  loadStationFonts,
  scrollBrowserFixture,
  serveStationFonts,
} from './scroll-browser-fixture';

const cascade = [
  'src-ui/src/index.css',
  'src-ui/src/components/control-surfaces.css',
  'src-ui/src/components/agent-model/AgentModelPicker.css',
]
  .map((file) => resolveCssImports(resolve(file)))
  .join('\n');

async function expectAgentRowType(rail: Locator) {
  const add = rail.getByText('Add an agent or engine');
  const agent = rail.getByRole('button', { name: 'Codex', exact: true });
  const type = (row: Locator) =>
    row.evaluate((element) => {
      const { fontFamily, fontSize } = getComputedStyle(element);
      return { fontFamily, fontSize };
    });
  expect(await add.isVisible()).toBe(true);
  expect(await type(add)).toEqual(await type(agent));
}

const fixture = (width = 900) => `
  import React, {useRef, useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {AgentModelPicker} from './src-ui/src/components/agent-model/AgentModelPicker';
  import {modelChoiceKey} from './src-ui/src/settings/modelPickerSelection';

  const models = Array.from({length:150},(_, index) => ({
    id: 'model-' + (index + 1),
    name: 'Model ' + (index + 1),
    capabilities: index === 149
      ? {serviceTiers:[{id:'standard',name:'Standard'},{id:'ultrafast',name:'Ultrafast'}],defaultServiceTier:'standard',contextWindow:200000}
      : {supportsFastMode:true,supportsEffort:true,supportedEffortLevels:['low','high']},
  }));
  function Page() {
    const anchor = useRef(null);
    const [options, setOptions] = useState({});
    const [selected, setSelected] = useState(models[148]);
    const [open, setOpen] = useState(false);
    const width = ${width};
    return <div data-popover-boundary="" style={{width,position:'fixed',bottom:20,left:20}}>
      <button ref={anchor} onClick={() => setOpen(true)}>Open picker</button>
      {open && <AgentModelPicker
        entries={[{slug:'codex',name:'Codex',models,engineDefault:true},{slug:'claude',name:'Claude Code',engineDefault:true,models:[{id:'sonnet',name:'Sonnet'}]}]}
        agentSlug="codex" modelKey={modelChoiceKey(selected)} anchorRef={anchor}
        autopilot={<button type="button" className="choice-trigger autopilot-chip autopilot-chip--panel">Autopilot · Off</button>}
        approvals={<button type="button" className="choice-trigger">Approvals</button>}
        onClose={() => setOpen(false)} onSelect={({model}) => setSelected(model)}
        runtimeOptions={options}
        onRuntimeOptionChange={(key,value) => setOptions(current => ({...current,[key]:value}))}
      />}
    </div>;
  }
  createRoot(document.getElementById('root')).render(<Page />);
`;

test('reply marks stay distinct from the warning on a phone and desktop', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(`
    import React, {useRef} from 'react';
    import {createRoot} from 'react-dom/client';
    import {AgentModelChip} from './src-ui/src/components/agent-model/AgentModelChip';
    import {AgentIcon} from './src-ui/src/components/icons/AgentIcon';
    function App() {
      const buttonRef=useRef(null);
      return <div className="chat-input" data-phone-compact="">
        <AgentModelChip buttonRef={buttonRef} open={false} onOpen={()=>{}}
          agentMark={<AgentIcon agent={{name:'Release notes',icon:'📚'}} size="small"/>}
          engineId="codex" model="GPT-5.4" label="Release notes" safety="Full access"/>
      </div>;
    }
    createRoot(document.getElementById('root')).render(<App/>);
  `);
  try {
    await page.addStyleTag({ content: cascade });
    const trigger = page.getByRole('button', { name: 'Release notes' });
    const mark = trigger.locator('[data-brand-key="codex"]');
    const warning = trigger.locator('.agent-model-trigger__safety svg');
    await warning.waitFor();
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await page
        .locator('.chat-input')
        .evaluate(
          (box, compact) => box.toggleAttribute('data-phone-compact', compact),
          width < 560,
        );
      const engine = (await mark.boundingBox())!;
      const triangle = (await warning.boundingBox())!;
      const box = (await trigger.boundingBox())!;
      expect(triangle.x).toBeGreaterThan(engine.x + engine.width);
      expect(triangle.x + triangle.width).toBeLessThanOrEqual(
        box.x + box.width,
      );
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('desktop opening scrolls to the selected model and arrow navigation reaches row 150', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture(), [], {
    viewport: { width: 1440, height: 900 },
  });
  try {
    await page.addStyleTag({ content: cascade });
    await page.getByRole('button', { name: 'Open picker' }).click();
    const picker = page.getByRole('dialog', { name: 'Agent & model' });
    const row = picker.getByRole('button', { name: 'Model 149', exact: true });
    await expect
      .poll(async () =>
        row.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          const panel = element
            .closest('section[aria-label=Models]')!
            .getBoundingClientRect();
          return {
            withinList: rect.top >= panel.top && rect.bottom <= panel.bottom,
            rowBounds: [rect.top, rect.bottom],
            listBounds: [panel.top, panel.bottom],
          };
        }),
      )
      .toMatchObject({ withinList: true });
    await expectAgentRowType(
      picker.getByRole('navigation', { name: 'Agents' }),
    );
    await row.focus();
    await page.keyboard.press('ArrowDown');
    expect(
      await picker
        .getByRole('button', { name: 'Model 150', exact: true })
        .evaluate((element) => element === document.activeElement),
    ).toBe(true);
    await picker.getByRole('searchbox').fill('Model 150');
    expect(await picker.locator('[data-model-row]').count()).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('a matching app sits below the message and keeps its highlight on hover', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture(), [], {
    viewport: { width: 1440, height: 900 },
  });
  try {
    await page.addStyleTag({ content: cascade });
    await page.getByRole('button', { name: 'Open picker' }).click();
    const picker = page.getByRole('dialog', { name: 'Agent & model' });
    const search = picker.getByRole('searchbox');
    await search.fill('Sonnet');
    const link = picker.getByRole('button', { name: 'Found in Claude Code' });
    const label = picker.getByText('No model called “Sonnet” in Codex.');
    await label.scrollIntoViewIfNeeded();
    const bounds = (await label.boundingBox())!;
    expect((await link.boundingBox())!.y).toBeGreaterThanOrEqual(
      bounds.y + bounds.height - 0.5,
    );
    const rail = picker.getByRole('navigation', { name: 'Agents' });
    const codex = rail.getByRole('button', { name: 'Codex' });
    const claude = rail.getByRole('button', { name: 'Claude Code' });
    const fill = () =>
      claude.evaluate((el) => getComputedStyle(el).backgroundColor);
    const active = await codex.evaluate(
      (el) => getComputedStyle(el).backgroundColor,
    );
    await link.click();
    await claude.hover();
    await expect.poll(fill).toBe(active);
    expect(await codex.getAttribute('aria-current')).toBe('true');
    expect(await claude.getAttribute('aria-pressed')).toBe('true');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test.each([360, 390, 412])(
  'phone %ipx keeps both agent names above the models and the run options below',
  async (width) => {
    const { browser, page, errors } = await scrollBrowserFixture(
      fixture(),
      [],
      {
        viewport: { width, height: 844 },
        isMobile: true,
        hasTouch: true,
      },
    );
    try {
      await page.addStyleTag({ content: cascade });
      await page.getByRole('button', { name: 'Open picker' }).tap();
      const picker = page.getByRole('dialog', { name: 'Agent & model' });
      const rail = picker.getByRole('navigation', { name: 'Agents' });
      const models = picker.getByRole('region', { name: 'Models' });
      const effortPill = picker.getByRole('button', { name: /^Effort ·/ });
      const agent = rail.getByRole('button', { name: 'Codex', exact: true });
      const row = picker.getByRole('button', {
        name: 'Model 149',
        exact: true,
      });
      const approval = picker.getByRole('button', { name: 'Approvals' });
      await effortPill.waitFor();
      expect(await effortPill.getAttribute('aria-expanded')).toBe('false');
      expect(await picker.getByRole('group', { name: 'Effort' }).count()).toBe(
        0,
      );
      await picker.evaluate(async (panel) => {
        await Promise.all(
          panel.getAnimations().map((animation) => animation.finished),
        );
      });
      const autopilot = picker.getByRole('button', { name: /^Autopilot/ });
      for (const target of [effortPill, autopilot, approval]) {
        const corners = await target.evaluate((button) => {
          const style = getComputedStyle(button);
          const [x, y] = style.borderTopLeftRadius.split(' ').map(parseFloat);
          return [x, (y ?? x) - parseFloat(style.borderTopWidth)];
        });
        expect(corners).toEqual([6, 6]);
      }
      for (const target of [agent, row, effortPill, autopilot, approval])
        expect(
          (await target.boundingBox())!.height,
          (await target.textContent()) ?? undefined,
        ).toBeGreaterThanOrEqual(44);
      const [favoritesBox, currentBox, modelsBox, summaryBox] =
        await Promise.all([
          rail.getByRole('button', { name: 'Favorites' }).boundingBox(),
          agent.boundingBox(),
          models.boundingBox(),
          effortPill.boundingBox(),
        ]);
      const second = rail.getByRole('button', {
        name: 'Claude Code',
        exact: true,
      });
      const secondBox = await second.boundingBox();
      expect(secondBox!.y).toBeGreaterThanOrEqual(
        currentBox!.y + currentBox!.height - 0.5,
      );
      expect(secondBox!.y + secondBox!.height).toBeLessThanOrEqual(
        modelsBox!.y + 0.5,
      );
      expect(favoritesBox!.x).toBeGreaterThanOrEqual(
        currentBox!.x + currentBox!.width - 0.5,
      );
      const star = await picker
        .getByRole('button', { name: 'Add Model 149 to favorites' })
        .boundingBox();
      expect(star!.width).toBeGreaterThanOrEqual(44);
      expect(star!.height).toBeGreaterThanOrEqual(44);
      await expectAgentRowType(rail);
      const add = await rail.getByText('Add an agent or engine').boundingBox();
      expect(add!.y).toBeGreaterThanOrEqual(
        secondBox!.y + secondBox!.height - 0.5,
      );
      // Summary pill strip sits pinned below the rail + models while keeping focus on model selection.
      expect(modelsBox!.y + modelsBox!.height).toBeLessThanOrEqual(
        summaryBox!.y + 1,
      );
      const [pillBefore, footerBefore] = await Promise.all([
        effortPill.boundingBox(),
        approval.boundingBox(),
      ]);
      await models.evaluate((region) => {
        region.scrollTop = region.scrollHeight;
      });
      expect(await effortPill.boundingBox()).toEqual(pillBefore);
      expect(await approval.boundingBox()).toEqual(footerBefore);
      // Expanding the Effort pill reveals the inline segmented choices; tapping again collapses.
      const searchBefore = await picker.getByRole('searchbox').boundingBox();
      await effortPill.tap();
      const effort = picker.getByRole('group', { name: 'Effort' });
      await effort.waitFor();
      expect(await effortPill.getAttribute('aria-expanded')).toBe('true');
      expect(await effort.isVisible()).toBe(true);
      expect(await picker.getByRole('searchbox').boundingBox()).toEqual(
        searchBefore,
      );
      expect(
        await picker.getByRole('checkbox', { name: 'Fast mode' }).count(),
      ).toBe(1);
      await effortPill.tap();
      expect(await effortPill.getAttribute('aria-expanded')).toBe('false');
      expect(await picker.getByRole('searchbox').isVisible()).toBe(true);
      expect(await approval.isVisible()).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test('a keyboard resize during a touch keeps the second agent under the finger', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture(), [], {
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    await page.addStyleTag({ content: cascade });
    await page.getByRole('button', { name: 'Open picker' }).tap();
    const second = page.getByRole('button', {
      name: 'Claude Code',
      exact: true,
    });
    await second.waitFor();
    await second.evaluate(async (el) =>
      Promise.all(
        el
          .closest('[role="dialog"]')!
          .getAnimations()
          .map((animation) => animation.finished),
      ).then(() => undefined),
    );
    const before = (await second.boundingBox())!;
    const client = await page.context().newCDPSession(page);
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [
        { x: before.x + before.width / 2, y: before.y + before.height / 2 },
      ],
    });
    await page.evaluate(async () => {
      const viewport = window.visualViewport!;
      Object.defineProperty(viewport, 'height', {
        configurable: true,
        value: 417,
      });
      viewport.dispatchEvent(new Event('resize'));
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    });
    expect(await second.boundingBox()).toEqual(before);
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
    await expect.poll(() => second.getAttribute('aria-pressed')).toBe('true');
    await page.getByRole('searchbox').focus();
    await expect.poll(() => second.getAttribute('aria-expanded')).toBe('false');
    expect((await second.boundingBox())!.y).toBeLessThan(before.y);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('phone run options follow the selected model and apply its advertised speed tier', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture(), [], {
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    await page.addStyleTag({ content: cascade });
    await page.getByRole('button', { name: 'Open picker' }).tap();
    const picker = page.getByRole('dialog', { name: 'Agent & model' });
    await picker.getByRole('button', { name: /^Effort ·/ }).tap();
    await picker
      .getByRole('checkbox', { name: 'Fast mode' })
      .waitFor({ state: 'attached' });
    await picker.getByRole('button', { name: 'Model 150', exact: true }).tap();
    const speed = picker.getByRole('group', { name: 'Speed' });
    await speed.waitFor();
    expect(await picker.getByRole('group', { name: 'Effort' }).count()).toBe(0);
    expect(
      await picker.getByRole('checkbox', { name: 'Fast mode' }).count(),
    ).toBe(0);
    expect(
      await speed.getByRole('radio', { name: 'Standard' }).isChecked(),
    ).toBe(true);
    await speed.getByText('Ultrafast', { exact: true }).tap();
    expect(
      await speed.getByRole('radio', { name: 'Ultrafast' }).isChecked(),
    ).toBe(true);
    expect(await picker.getByText('Context window · 200k').isVisible()).toBe(
      true,
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test.each([559, 280])(
  'a %ipx dock keeps the desktop picker inside its boundary with vertical rail and collapsible options',
  async (width) => {
    const { browser, page, errors } = await scrollBrowserFixture(
      fixture(width),
      [],
      {
        viewport: { width: 1440, height: 900 },
      },
    );
    try {
      await page.addStyleTag({ content: cascade });
      await page.getByRole('button', { name: 'Open picker' }).click();
      const picker = page.getByRole('dialog', { name: 'Agent & model' });
      const effortPill = picker.getByRole('button', { name: /^Effort ·/ });
      await effortPill.waitFor();
      const bounds = await picker.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.x).toBeGreaterThanOrEqual(20);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(20 + width);
      await effortPill.click();
      const effort = picker.getByRole('group', { name: 'Effort' });
      await effort.waitFor();
      expect(await effort.isVisible()).toBe(true);
      expect(await picker.getByRole('searchbox').isVisible()).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test.each([320, 1440])(
  'work defaults fit and select the saved model after reopening at %ipx',
  async (width) => {
    const { browser, page, errors } = await scrollBrowserFixture(
      `
    import { useRef, useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { AuthorityPersistenceContext } from './src-ui/src/contexts/AuthorityPersistenceContext';
    import { StartModelPicker } from './src-ui/src/components/chat-start/StartMenus';
    const client = new QueryClient({defaultOptions:{queries:{staleTime: Infinity}}});
    client.setQueryData(['feature-previews','default'],[{id:'project-coordination',enabled:true}]);
    const models = [{id:'deep', name: 'Long model name '.repeat(6)}, {id:'fast',name:'Fast'}];
    function Page(){
      const anchor=useRef(null);
      const [open,setOpen]=useState(false);
      const [model,setModel]=useState('deep');
      return <div style={{position:'fixed',bottom:15,left:15}}>
        <button ref={anchor} onClick={()=>{
          setOpen(true);
          window.firstLayout = new Promise(resolve => requestAnimationFrame(() => {
            const rail = document.querySelector('nav[aria-label="Agents"]');
            const models = document.querySelector('section[aria-label="Models"]');
            resolve(rail && models && rail.getBoundingClientRect().bottom <= models.getBoundingClientRect().top + 0.5);
          }));
        }}>Pick model</button>
        {open && <StartModelPicker anchor={anchor.current} layer="dialog"
          models={models} loading={false} modelConnections={[]} defaultModel={{id:model}}
          onClose={()=>{setModel('fast');setOpen(false)}} onSelect={()=>{}}
          workDefaults={{binding:'project-one',onApply:(entry,job)=>{window.applied=[entry.id,job]}}}
        />}
      </div>
    }
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}>
      <AuthorityPersistenceContext.Provider value={{namespace:'owner',status:'verified',observation:null}}>
        <Page/>
      </AuthorityPersistenceContext.Provider>
    </QueryClientProvider>);
  `,
      [],
      {
        viewport: { width, height: 844 },
        hasTouch: width === 320,
        isMobile: width === 320,
      },
      serveStationFonts,
    );
    try {
      page.setDefaultTimeout(3500);
      await page.addStyleTag({ content: cascade });
      await loadStationFonts(page);
      const open = page.getByRole('button', { name: 'Pick model' });
      await open.click();
      const select = page.getByLabel('Work defaults');
      await select.click();
      await page.getByText('Save for Writing', { exact: true }).click();
      await page.getByText('Writing default saved on this device.').waitFor();
      await page.keyboard.press('Escape');
      await open.click();
      await select.waitFor();
      const box = await select.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      if (width === 320) expect(box!.height).toBeGreaterThanOrEqual(44);
      if (process.env.STATION_GUIDE_SCREENSHOTS)
        await page.screenshot({
          path: resolve(
            process.env.STATION_GUIDE_SCREENSHOTS,
            `defaults-${width}.png`,
          ),
          animations: 'disabled',
        });
      const firstLayout = await page.evaluate(() =>
        Reflect.get(window, 'firstLayout'),
      );
      const picker = page.getByRole('dialog', { name: 'Agent & model' });
      const agent = picker.getByRole('button', {
        name: 'This agent',
        exact: true,
      });
      expect(
        await agent
          .locator('.agent-model-picker__rail-label')
          .evaluate((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            return range.getClientRects().length;
          }),
      ).toBe(1);
      expect(firstLayout).toBe(width === 320);
      await select.click();
      await page.getByText(/Writing · Long model name/).click();
      expect(await page.evaluate(() => Reflect.get(window, 'applied'))).toEqual(
        ['deep', 'Writing'],
      );
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);
