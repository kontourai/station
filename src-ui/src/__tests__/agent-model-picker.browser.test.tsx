import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const cascade = [
  'src-ui/src/index.css',
  'src-ui/src/components/control-surfaces.css',
  'src-ui/src/components/agent-model/AgentModelPicker.css',
]
  .map((file) => resolveCssImports(resolve(file)))
  .join('\n');

const fixture = (width = 900) => `
  import React, {useRef, useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {AgentModelPicker} from './src-ui/src/components/agent-model/AgentModelPicker';
  import {modelChoiceKey} from './src-ui/src/settings/modelPickerSelection';

  const models = Array.from({length:150},(_, index) => ({
    id: 'model-' + (index + 1),
    name: 'Model ' + (index + 1),
    capabilities: {supportsEffort:true,supportedEffortLevels:['low','high']},
  }));
  function Page() {
    const anchor = useRef(null);
    const [selected, setSelected] = useState(models[148]);
    const [open, setOpen] = useState(false);
    const width = ${width};
    return <div data-popover-boundary="" style={{width,position:'fixed',bottom:20,left:20}}>
      <button ref={anchor} onClick={() => setOpen(true)}>Open picker</button>
      {open && <AgentModelPicker
        entries={[{slug:'codex',name:'Codex',models},{slug:'claude',name:'Claude Code',models:[]}]}
        agentSlug="codex" modelKey={modelChoiceKey(selected)} anchorRef={anchor}
        approvals={<button type="button">Approvals</button>}
        onClose={() => setOpen(false)} onSelect={({model}) => setSelected(model)}
        onRuntimeOptionChange={() => {}}
      />}
    </div>;
  }
  createRoot(document.getElementById('root')).render(<Page />);
`;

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

test.each([360, 390, 412])(
  'phone %ipx opens the options page and returns to models',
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
      const options = picker.getByRole('button', { name: 'Options ›' });
      await options.waitFor();
      const rail = picker.getByRole('navigation', { name: 'Agents' });
      const agent = rail.getByRole('button', { name: 'Codex', exact: true });
      const row = picker.getByRole('button', {
        name: 'Model 149',
        exact: true,
      });
      const approval = picker.getByRole('button', { name: 'Approvals' });
      for (const target of [options, agent, row, approval])
        expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      const [favorites, current] = await Promise.all([
        rail.getByRole('button', { name: 'Favorites' }).boundingBox(),
        agent.boundingBox(),
      ]);
      expect(favorites!.y).toBe(current!.y);
      expect(favorites!.x + favorites!.width).toBeLessThanOrEqual(current!.x);
      await picker.evaluate(async (panel) => {
        await Promise.allSettled(
          panel.getAnimations().map((animation) => animation.finished),
        );
      });
      const footerBefore = await approval.boundingBox();
      await picker
        .getByRole('region', { name: 'Models' })
        .evaluate((region) => {
          region.scrollTop = region.scrollHeight;
        });
      expect(await approval.boundingBox()).toEqual(footerBefore);
      await options.tap();
      await picker.getByRole('group', { name: 'Effort' }).waitFor();
      await picker.getByRole('button', { name: '‹ Models' }).tap();
      await picker.getByRole('searchbox').waitFor();
      expect(
        await picker.getByRole('button', { name: 'Approvals' }).isVisible(),
      ).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test.each([559, 280])(
  'a %ipx dock keeps the desktop picker inside its boundary with compact options',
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
      const options = picker.getByRole('button', { name: 'Options ›' });
      await options.waitFor();
      const bounds = await picker.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.x).toBeGreaterThanOrEqual(20);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(20 + width);
      await options.click();
      await picker.getByRole('group', { name: 'Effort' }).waitFor();
      await picker.getByRole('button', { name: '‹ Models' }).click();
      await picker.getByRole('searchbox').waitFor();
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);
