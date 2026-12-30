import { resolve } from 'node:path';
import { expect as check } from '@playwright/test';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  scrollBrowserFixture,
  serveStationFonts,
} from './scroll-browser-fixture';

const entry = [
  'src-ui/src/index.css',
  'src-ui/src/components/control-surfaces.css',
]
  .map((file) => resolveCssImports(resolve(file)))
  .join('\n');

const fixture = `
  import {useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {StartComposer} from './src-ui/src/components/chat-start/StartComposer';
  import './src-ui/src/views/HomeView.css';
  import './src-ui/src/views/project-page/ProjectOverviewSection.css';
  import './src-ui/src/components/chat-start/ChatStart.css';
  import './src-ui/src/components/editor-controls.css';
  const entry = document.createElement('style');
  entry.textContent = ${JSON.stringify(entry)};
  document.head.append(entry);
  const noop=()=>{};
  const client=new QueryClient({defaultOptions:{queries:{retry:false,enabled:false}}});
  const station={name:'Station',slug:'station',engineId:'claude'};
  const custom={name:'Release notes and documentation reviewer',slug:'reviewer',icon:'brand:station',engineId:'codex'};
  function Box({place,mode}) {
    const home=place==='home';
    const project=place==='project';
    return <StartComposer
      compact={home||project} rest={home?'line':undefined}
      layout={place==='draft'?'draft':undefined}
      projectFixed={project} hideLocation={project} hideHeading={project}
      placeholder={project?'What should we do in Studio?':'What would you like to do?'}
      prompt={home&&mode.startsWith('open')?'Check the notes':''} onPromptChange={noop}
      agent={mode==='loading'?{status:'loading'}:{status:'ready', needsSetup:false,...(
          mode==='empty'||mode==='open'?{}:
          mode==='missing'||mode==='openMissing'?{agent:custom,environmentId:'away',onChooseModel:noop}:
          mode==='scaled'?{agent:{name:'Codex',slug:'codex',engineId:'codex'},modelLabel:'GPT 5.3 Codex'}:
          {agent:mode==='long'?custom:station,modelLabel:'Opus 4.1'}
      )}}
      project={{status:'ready', label:project?'Studio':'No project',isGlobal:!project}}
      onOpenAgents={noop} onOpenModel={noop} onOpenProject={noop}
      canStart={mode==='long'||mode==='selected'||mode==='openSelected'||(home&&mode==='open')} pending={mode==='pending'} promptReadOnly={mode==='pending'} onStart={noop}
      files={{list:[],onAdd:files=>document.body.dataset.file=files[0].name,onRemove:noop}}
      voice={{state:'idle',supported:true,onStart:noop,onStop:noop}}
      overflowActions={[
        {key:'skills',label:'Use a visual skill',checked:false,onSelect:trigger=>document.body.dataset.trigger=trigger.getAttribute('aria-label')},
        {key:'link',label:'Copy link to this draft',disabled:true,disabledReason:'Write a message first',onSelect:()=>{throw Error('Disabled action ran')}},
      ]}
    />;
  }
  function Example(){
    const [mode,setMode]=useState('empty');
    window.setMode=setMode;
    return <QueryClientProvider client={client}>
    <section className="project-overview"><div className="project-overview__start"><div><Box mode={mode} place="project"/></div></div></section>
    <section className="home-view"><div className="home-view__start start-line"><div><Box mode={mode} place="home"/></div></div></section>
    <div className="new-chat-modal new-chat-draft"><Box mode={mode} place="draft"/></div>
  </QueryClientProvider>
  }
  createRoot(document.getElementById('root')).render(<Example/>);
`;

// Only the remote catalog is a stand-in. Two choices require the user to pick one.
const catalog: Plugin = {
  name: 'two-models',
  setup(builder) {
    builder.onResolve({ filter: /useStationModelCatalog$/ }, ({ path }) => ({
      path,
      namespace: 'remote',
    }));
    builder.onLoad({ filter: /.*/, namespace: 'remote' }, () => ({
      contents: `export const useStationModelCatalog=()=>({stationName:'Workshop',models:[{available:true,id:'one'},{available:true,id:'two'}]});`,
    }));
  },
};

// Hold only the first import. The menu that arrives is the shipped one.
const holdActions: Plugin = {
  name: 'hold-start-actions',
  setup(builder) {
    builder.onResolve({ filter: /^[.]\/StartActions$/ }, ({ path, kind }) =>
      kind === 'dynamic-import' ? { path, namespace: 'waiting' } : undefined,
    );
    builder.onLoad({ filter: /.*/, namespace: 'waiting' }, () => ({
      resolveDir: resolve('src-ui/src/components/chat-start'),
      contents: `export {default} from './StartActions';
        await new Promise(resolve=>{window.finishMenu=resolve});`,
    }));
  },
};

async function startBoxes(plugins: Plugin[] = []) {
  const picture = await scrollBrowserFixture(
    fixture,
    [catalog, ...plugins],
    {},
    serveStationFonts,
  );
  try {
    const { page } = picture;
    await page
      .getByRole('button', { name: 'Dictate message' })
      .first()
      .waitFor();
    await page.evaluate(async () => {
      for (const font of ['400 13px "DM Sans"', '500 13px "Hanken Grotesk"'])
        if (!(await document.fonts.load(font)).length) throw Error(font);
      await document.fonts.ready;
    });
    return picture;
  } catch (error) {
    await picture.browser.close();
    throw error;
  }
}

test('start controls share one row on Home, Project and New chat', async () => {
  const { browser, page, errors } = await startBoxes();
  try {
    const triggers = page.getByTestId('run-setup-trigger');
    await check(triggers).toHaveCount(3);
    for (const theme of ['light', 'dark']) {
      await page.evaluate(
        (t) => (document.documentElement.dataset.theme = t),
        theme,
      );
      for (const width of [320, 360, 390, 412, 1440]) {
        await page.setViewportSize({ width, height: 920 });
        const phone = width < 1440;
        await check(
          page
            .locator('.project-overview, .new-chat-modal')
            .getByRole('button', { name: 'Composer actions' }),
        ).toHaveCount(phone ? 2 : 0);
        for (const scenario of [
          'empty',
          'selected',
          'long',
          'missing',
          'open',
          'openSelected',
          'openMissing',
          'scaled',
          'emptyScaled',
          'missingScaled',
          'openScaled',
          'openMissingScaled',
        ]) {
          const mode = scenario.replace('Scaled', '');
          await page.evaluate(
            (scaled) => {
              const root = document.documentElement;
              if (scaled) {
                root.dataset.density = 'compact';
                root.style.setProperty('--st-font-scale', '1.25');
              } else {
                delete root.dataset.density;
                root.style.removeProperty('--st-font-scale');
              }
            },
            mode === 'scaled' || scenario.endsWith('Scaled'),
          );
          // While the Agent list loads, the picker is unmounted but the
          // fallback text is already “Choose agent”. Fit it on arrival.
          if (scenario === 'empty' && width === 320) {
            await page.evaluate(() =>
              Reflect.get(window, 'setMode')('loading'),
            );
            await check(triggers).toHaveCount(0);
          }
          await page.evaluate((m) => Reflect.get(window, 'setMode')(m), mode);
          const label =
            mode === 'empty' || mode === 'open'
              ? /^Choose agent$/
              : mode === 'missing' || mode === 'openMissing'
                ? /Release notes and documentation reviewer · Choose a model/
                : mode === 'scaled'
                  ? /Codex · GPT 5.3 Codex/
                  : mode === 'long'
                    ? /Release notes and documentation reviewer · Opus 4.1/
                    : /Station · Opus 4.1/;
          await check(triggers.first()).toHaveAccessibleName(label);
          if (mode === 'selected') {
            await check(
              triggers.locator('[data-brand-key="station"] svg'),
            ).toHaveCount(3);
            await check(
              triggers.locator('[data-brand-key="claude"] svg'),
            ).toHaveCount(3);
          }
          await page.evaluate(
            () =>
              new Promise((done) =>
                requestAnimationFrame(() => requestAnimationFrame(done)),
              ),
          );
          const rows = await triggers.evaluateAll((buttons) =>
            buttons.map((b) => {
              const a = b.closest('.start-composer__actions')!;
              const row = a.getBoundingClientRect();
              const buttons = Array.from(a.querySelectorAll('button'), (el) =>
                el.getBoundingClientRect(),
              ).filter((r) => r.width);
              const value = b.querySelector<HTMLElement>(
                '.composer-choice__value',
              )!;
              const hint = b
                .closest('form')!
                .querySelector<HTMLElement>(
                  '.start-composer__start-reason[data-choice]',
                );
              return {
                prompt: Array.from(
                  value.querySelectorAll<HTMLElement>(
                    '.composer-run-control__label > *',
                  ),
                )
                  .filter((part) => part.offsetWidth)
                  .map((part) => part.textContent)
                  .join(''),
                hint: hint?.offsetWidth ? hint.textContent : '',
                fitsHome:
                  !b.closest('.start-line') ||
                  !!b.closest('[data-open]') ||
                  b.closest('form')!.getBoundingClientRect().height <=
                    b.closest('.start-line')!.getBoundingClientRect().height +
                      1,
                projectWhole: Array.from(
                  a.querySelectorAll('.start-composer__project-name'),
                ).every(
                  (el) => !el.clientWidth || el.clientWidth >= el.scrollWidth,
                ),
                name: b.getAttribute('aria-label'),
                title: b.getAttribute('title'),
                tools: Array.from(
                  a.querySelectorAll('.start-composer__tools button'),
                )
                  .filter((el) => el.getBoundingClientRect().width)
                  .map((el) => el.getAttribute('aria-label')),
                whole: Array.from(
                  value.querySelectorAll('.composer-run-control__label > *'),
                ).every((el) => {
                  const r = el.getBoundingClientRect(),
                    line = value.getBoundingClientRect();
                  return (
                    !r.width ||
                    (el.clientWidth >= el.scrollWidth &&
                      r.left >= line.left - 0.5 &&
                      r.right <= line.right + 0.5 &&
                      r.top >= line.top - 0.5 &&
                      r.bottom <= line.bottom + 0.5)
                  );
                }),
                height: row.height,
                overlap: buttons.some(
                  (r, i) => i && r.left < buttons[i - 1]!.right - 0.5,
                ),
                targets: buttons.every(
                  (r) =>
                    r.width >= 44 &&
                    r.height >= 44 &&
                    r.left >= 0 &&
                    r.right <= innerWidth,
                ),
                names: value.clientWidth,
                content: value.scrollWidth,
                mark: b
                  .querySelector('.composer-run-control__agent-mark')!
                  .getBoundingClientRect().width,
                engine:
                  b
                    .querySelector('.composer-run-control__engine-mark')
                    ?.getBoundingClientRect().width ?? 0,
                scroll: document.documentElement.scrollWidth,
              };
            }),
          );
          for (const [index, row] of rows.entries()) {
            const at = [
              theme,
              width,
              scenario,
              ['Project', 'Home', 'New chat'][index],
              JSON.stringify(row),
            ].join(' ');
            expect(row.name, at).toMatch(label);
            expect(row.title, at).toEqual(row.name);
            expect(row.whole, at).toBe(true);
            expect(row.fitsHome, at).toBe(true);
            if (
              mode === 'empty' ||
              mode === 'open' ||
              mode === 'missing' ||
              mode === 'openMissing'
            ) {
              expect([row.prompt, row.hint].filter(Boolean), at).toEqual([
                mode === 'empty' || mode === 'open'
                  ? 'Choose agent'
                  : 'Choose a model',
              ]);
            } else expect(row.hint, at).toBe('');
            expect(row.projectWhole, at).toBe(true);
            if (phone)
              expect(row.tools, at).toEqual(
                index === 1 && !mode.startsWith('open')
                  ? []
                  : ['Composer actions', 'Dictate message'],
              );
            expect(row.height, at).toBe(44);
            expect(row.targets, at).toBe(true);
            expect(row.overlap, at).toBe(false);
            expect(row.mark, at).toBeGreaterThan(0);
            expect(row.scroll, at).toBeLessThanOrEqual(width);
            if (mode === 'long' || mode === 'missing' || mode === 'openMissing')
              expect(row.engine, at).toBeGreaterThan(0);
            if (mode === 'empty' || mode === 'open') {
              expect(row.engine, at).toBe(0);
              if (width >= 390 && mode !== 'open')
                expect(row.names, at).toBeGreaterThan(0);
              if (row.names)
                expect(row.names, at).toBeGreaterThanOrEqual(row.content);
            }
          }
        }
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);

test('the phone + opens attachments first, runs the other actions and returns focus', async () => {
  const { browser, page, errors } = await startBoxes([holdActions]);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    const form = page.locator('.project-overview');
    const add = form.getByRole('button', { name: 'Composer actions' });
    await check(add).toBeVisible();
    await check(
      form.getByRole('button', { name: /Attach files|More start options/ }),
    ).toHaveCount(0);
    const start = form.getByRole('button', { name: 'Start', exact: true });
    const before = await start.boundingBox();
    await add.press('Enter');
    // Repeat the press before the delayed window makes the form inert.
    await page.keyboard.press('Enter');
    const waiting = page.getByRole('dialog', { name: 'Composer actions' });
    await check(waiting.getByRole('status', { name: 'Loading' })).toBeVisible();
    await check(
      form.locator('.composer-actions-menu__trigger'),
    ).toHaveAttribute('aria-expanded', 'true');
    expect(await form.locator('.start-composer__start').boundingBox()).toEqual(
      before,
    );
    await page.evaluate(() => Reflect.get(window, 'finishMenu')());
    const menu = page.getByRole('menu', { name: 'Composer actions' });
    const attach = menu.getByRole('menuitem', { name: 'Attach files' });
    await check(menu.getByRole('menuitem').first()).toHaveAccessibleName(
      'Attach files',
    );
    await check(attach).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await check(menu.getByRole('menuitemcheckbox')).toBeFocused();
    await page.keyboard.press('End');
    const link = menu.getByRole('menuitem', {
      name: 'Copy link to this draft',
      exact: true,
    });
    await check(link).toBeFocused();
    await check(link).toBeDisabled();
    await check(link).toHaveAccessibleDescription('Write a message first');
    await page.keyboard.press('Enter');
    await check(menu).toBeVisible();
    await page.keyboard.press('Escape');
    await check(add).toBeFocused();
    await add.click();
    const chooser = page.waitForEvent('filechooser', { timeout: 3000 });
    await attach.click();
    await (await chooser).setFiles({
      name: 'note.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('A note'),
    });
    await check(page.locator('body')).toHaveAttribute('data-file', 'note.txt');
    await check(add).toBeFocused();
    await add.click();
    await menu.getByRole('menuitemcheckbox').click();
    await check(page.locator('body')).toHaveAttribute(
      'data-trigger',
      'Composer actions',
    );
    await check(add).toBeFocused();
    await add.click();
    await check(attach).toBeFocused();
    await page.evaluate(() => Reflect.get(window, 'setMode')('pending'));
    await check(add).toBeDisabled();
    await check(menu).toHaveCount(0);
    await page.evaluate(() => Reflect.get(window, 'setMode')('selected'));
    await check(add).toBeEnabled();
    await check(add).toHaveAttribute('aria-expanded', 'false');
    const home = page.locator('.home-view');
    await home.getByRole('textbox').focus();
    const homeAdd = home.getByRole('button', { name: 'Composer actions' });
    await homeAdd.click();
    await check(attach).toBeFocused();
    await page.getByRole('button', { name: 'Close actions menu' }).click();
    await check(homeAdd).toBeFocused();
    await add.focus();
    await check(homeAdd).toBeHidden();
    await page.setViewportSize({ width: 1440, height: 900 });
    await check(
      form.getByRole('button', { name: 'Attach files' }),
    ).toBeVisible();
    await check(
      form.getByRole('button', { name: 'More start options' }),
    ).toBeVisible();
    await check(add).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
