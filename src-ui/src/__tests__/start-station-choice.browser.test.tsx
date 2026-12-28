import { resolve } from 'node:path';
import { expect as check } from '@playwright/test';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  fixtureRequestScope,
  scrollBrowserFixture,
} from './scroll-browser-fixture';

// Supply just the Station list. The menus and the model read use their real owners.
const stations: Plugin = {
  name: 'start-stations',
  setup(builder) {
    builder.onResolve(
      { filter: /useExecutionStationCatalog$/ },
      ({ path }) => ({
        path,
        namespace: 'stations',
      }),
    );
    builder.onLoad({ filter: /.*/, namespace: 'stations' }, () => ({
      contents: `
        const stations = [{id:'current',name:'Studio',kind:'current'}, {id:'lab',name:'Workshop',kind:'ssh'}];
        export const STATION_READINESS_WATCH_MS = 5000;
        export const effectiveExecutionStationId = id => id ?? 'current';
        export const useExecutionStations = () => ({
          enabled:true, settled:true, stations, peers:{isFetching:false},
          nameFor:id => stations.find(s=>s.id===id)?.name,
        });
      `,
    }));
  },
};
const css = [
  'src-ui/src/index.css',
  'src-ui/src/components/control-surfaces.css',
]
  .map((path) => resolveCssImports(resolve(path)))
  .join('\n');
const fixture = `
  import {createRoot} from 'react-dom/client';
  import {useState} from 'react';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
  import {StartComposer} from './src-ui/src/components/chat-start/StartComposer';
  import {StartPickerMenus} from './src-ui/src/components/chat-start/StartPickerMenus';
  import {StationChoiceTrigger} from './src-ui/src/components/chat-start/StartStationControl';
  import './src-ui/src/components/chat-start/ChatStart.css';
  import './src-ui/src/components/editor-controls.css';
  const entry = document.createElement('style');
  entry.textContent = ${JSON.stringify(css)};
  document.head.append(entry);
  window.scope = {apiBase: location.origin, authorityKey:'studio',isCurrent:()=>true};
  setClientCredentialResolver(()=>({origin:location.origin, requestAuthority:window.scope}));
  const client = new QueryClient({defaultOptions:{queries:{retry:false,enabled:false}}});
  const noop = () => {};
  const agent = {slug:'scout', name:'Scout', engineId:'opencode',definitionFingerprint:'scout-v1'};
  const selection = {
    viewModel:{scopedAgents:[agent]}, executionModelsForAgent:()=>[],
    defaultEffectiveModelForAgent:()=>({id:'local',label:'Local',source:'agent'}),
    acpConnections:[], modelConnections:[],
  };
  function App() {
    const [menu,setMenu] = useState();
    const [prompt,setPrompt] = useState('');
    const [choice,setChoice] = useState({});
    const start = {
      agent, modelChoiceFor:()=>choice,
      setExecutionEnvironment:(_,environmentId)=>setChoice({environmentId}),
      chooseModel:(_,model)=>setChoice({...model,modelId:model.id}),
    };
    const open = kind => trigger => setMenu({kind,trigger,agentSlug:agent.slug});
    return <div className="new-chat-modal new-chat-draft" style={{display:'flex',flexDirection:'column',height:'100vh'}}>
      <StartComposer layout="draft" prompt={prompt} onPromptChange={setPrompt}
        agent={{status:'ready',agent,needsSetup:false,modelLabel:choice.name??'Local',
          environmentId:choice.environmentId,executionAgentId:choice.executionAgentId,onChooseModel:start.chooseModel}}
        project={{status:'ready',label:'No project',isGlobal:true}}
        onOpenAgents={noop} onOpenModel={open('model')} onOpenProject={()=>document.body.dataset.project='opened'}
        onClearProject={noop} canStart={Boolean(prompt)} pending={false} onStart={()=>document.body.dataset.started='yes'}
        files={{list:[],onAdd:noop,onRemove:noop}}
        voice={{state:'idle',supported:true,onStart:noop,onStop:noop}}
        overflowActions={[{key:'settings',label:'More settings',onSelect:noop}]}
        stationControl={<StationChoiceTrigger choosable label={choice.environmentId==='lab'?'Runs on Workshop':'Runs on Studio'} onOpen={open('station')} />}
      />
      {menu && <StartPickerMenus menu={menu} setMenu={setMenu} layer="dialog" context="__global__"
        selection={selection} start={start} onSearch={noop} search="" icons={new Map()} accents={new Map()} />}
    </div>;
  }
  createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><App/></QueryClientProvider>);
`;

test('changing Station keeps the draft clear and asks for a model only when a choice exists', async () => {
  const { page, browser, errors } = await scrollBrowserFixture(fixture, [
    fixtureRequestScope,
    stations,
  ]);
  try {
    page.setDefaultTimeout(5000);
    let names = ['Swift', 'Pro'];
    let failed = false;
    let reads = 0;
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      '**/api/orchestration/delegations/options',
      async (route) => {
        reads++;
        await waiting;
        if (failed)
          return route.fulfill({
            status: 503,
            json: { success: false, error: 'Offline' },
          });
        await route.fulfill({
          json: {
            success: true,
            data: {
              environment: { id: route.request().postDataJSON().environmentId },
              targets: [
                {
                  id: 'scout',
                  definitionFingerprint: 'scout-v1',
                  engineId: 'opencode',
                  engineName: 'OpenCode',
                  executionDefault: true,
                  executionReady: true,
                  ready: true,
                  models: names.map((name) => ({
                    id: name,
                    name,
                    originalId: name,
                  })),
                },
              ],
            },
          },
        });
      },
    );
    const choose = async (name: string) => {
      await page
        .getByRole('button', { name: /Runs on .*Choose where/ })
        .click();
      await page
        .getByRole('dialog', { name: 'Where this work runs' })
        .getByRole('button', { name: new RegExp(name) })
        .click();
    };
    const field = page.getByRole('textbox', {
      name: 'What would you like done?',
    });
    const trigger = page.getByTestId('run-setup-trigger');
    const start = page.getByRole('button', { name: 'Start', exact: true });
    const draft = 'Review the changes to the release notes.';
    await field.fill(draft);
    await choose('Workshop');
    await check(
      page.getByRole('dialog', { name: 'Agent & model' }),
    ).toBeHidden();
    await check(page.getByText('Checking models on Workshop…')).toBeVisible();
    await check(start).toBeDisabled();
    await check(field).toHaveValue(draft);
    release();
    await check(trigger).toHaveAccessibleName(/Scout · Choose a model/);
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const model = trigger.locator('.composer-run-control__model');
      await check(model).toHaveText('Choose a model');
      expect(
        await model.evaluate((node) => {
          const text = document.createRange();
          text.selectNodeContents(node);
          const bounds = text.getBoundingClientRect();
          for (let el: Element | null = node; el; el = el.parentElement) {
            if (getComputedStyle(el).overflow === 'visible') continue;
            const box = el.getBoundingClientRect();
            if (
              bounds.left < box.left - 1 ||
              bounds.right > box.right + 1 ||
              bounds.top < box.top - 1 ||
              bounds.bottom > box.bottom + 1
            )
              return false;
          }
          return bounds.width > 0 && bounds.height > 0;
        }),
        `The complete model prompt fits at ${width}px`,
      ).toBe(true);
      await field.click();
      await field.press('Control+Enter');
      await check(field).toHaveValue(draft);
      await page.getByRole('button', { name: 'Project: No project' }).click();
      expect(await page.evaluate(() => document.body.dataset.project)).toBe(
        'opened',
      );
      await page.evaluate(() => delete document.body.dataset.project);
    }
    await trigger.click();
    await page
      .getByRole('button', { name: 'Agent & model: Scout, Choose a model' })
      .click();
    await page
      .getByRole('dialog', { name: 'Agent & model', exact: true })
      .getByRole('button', { name: /^Swift/ })
      .click();
    expect(reads).toBe(1);
    await check(trigger).toHaveAccessibleName(/Scout · Swift/);
    await page
      .getByRole('button', { name: 'Close settings', exact: true })
      .click();
    await choose('Studio');
    names = [];
    await choose('Workshop');
    await check(
      page.getByText(
        "OpenCode on Workshop lists no models, so you can't start it from here yet.",
      ),
    ).toBeVisible();
    await check(start).toBeDisabled();
    await check(field).toHaveValue(draft);
    await choose('Studio');
    failed = true;
    await choose('Workshop');
    const retry = page.getByRole('button', { name: 'Try again' });
    await check(retry).toBeVisible();
    expect(reads).toBe(4);
    await check(field).toHaveValue(draft);
    failed = false;
    names = ['Pro'];
    await retry.click();
    await check(trigger).toHaveAccessibleName(/Scout · Pro/);
    await check(start).toBeEnabled();
    await check(field).toHaveValue(draft);
    expect(
      await page.evaluate(() => document.body.dataset.started),
    ).toBeUndefined();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
