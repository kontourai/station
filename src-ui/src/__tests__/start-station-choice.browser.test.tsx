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
  import {ConnectionsProvider} from '@kontourai/station-connect';
  import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
  import './src-ui/src/components/editor-controls.css';
  import {StartComposer} from './src-ui/src/components/chat-start/StartComposer';
  import {StartPickerMenus} from './src-ui/src/components/chat-start/StartPickerMenus';
  import {StationChoiceTrigger} from './src-ui/src/components/chat-start/StartStationControl';
  import './src-ui/src/components/chat-start/ChatStart.css';
  const entry = document.createElement('style');
  entry.textContent = ${JSON.stringify(css)};
  document.head.append(entry);
  window.scope = {apiBase: location.origin, authorityKey:'studio',isCurrent:()=>true};
  setClientCredentialResolver(()=>({origin:location.origin, requestAuthority:window.scope}));
  const client = new QueryClient({defaultOptions:{queries:{retry:false,enabled:false}}});
  const noop = () => {};
  const agent = {slug:'scout', name:'Scout', engineId:'opencode',definitionFingerprint:'scout-v1'};
  const agents = [agent, {slug:'writer',name:'Writer',engineId:'claude'}];
  const selection = {
    viewModel:{scopedAgents:agents,flatList:agents,groups:[{label:'Agents',agents}]},
    modelsForAgent:()=>[{id:'local'}], executionModelsForAgent:()=>[],
    stillAnsweringFor:()=>[],
    defaultEffectiveModelForAgent:()=>({id:'local',label:'Local',source:'agent'}),
    acpConnections:[], modelConnections:[],
  };
  function App() {
    const [menu,setMenu] = useState();
    const [prompt,setPrompt] = useState('');
    const [choice,setChoice] = useState({});
    const start = {
      agent, modelChoiceFor:()=>choice, modelFor:()=>({label:'Local'}),
      setExecutionEnvironment:(_,environmentId)=>setChoice({environmentId}),
      chooseModel:(_,model)=>setChoice({...model,modelId:model.id}),
    };
    const open = kind => trigger => setMenu({kind,trigger,agentSlug:agent.slug});
    return <div className="new-chat-modal new-chat-draft" style={{display:'flex',flexDirection:'column',height:'100vh'}}>
      <StartComposer layout="draft" prompt={prompt} onPromptChange={setPrompt}
        agent={{status:'ready',agent,needsSetup:false,modelLabel:choice.name??'Local',
          environmentId:choice.environmentId,executionAgentId:choice.executionAgentId,onChooseModel:start.chooseModel}}
        project={{status:'ready',label:'No project',isGlobal:true}}
        onOpenAgents={open('agents')} onOpenModel={open('model')} onOpenProject={()=>document.body.dataset.project='opened'}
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
  createRoot(document.getElementById('root')).render(
    <ConnectionsProvider seedDefault={false}>
      <QueryClientProvider client={client}><App/></QueryClientProvider>
    </ConnectionsProvider>
  );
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
    for (const width of [390, 320, 1440]) {
      await page.setViewportSize({ width, height: width < 1440 ? 844 : 900 });
      const model = trigger.locator('.composer-run-control__model');
      await check(model).toHaveText('Choose a model');
      await check(trigger).toHaveAccessibleName(/Scout · Choose a model/);
      await check(trigger).toHaveAttribute('title', /Scout · Choose a model/);
      await check(
        trigger.locator('.composer-run-control__agent-mark'),
      ).toBeVisible();
      expect((await start.boundingBox())!.y).toBeCloseTo(
        (await trigger.boundingBox())!.y,
        0,
      );
      if (width === 320) await check(model).toBeHidden();
      else await check(model).toBeVisible();
      const size = await model.evaluate((node) => ({
        width: node.clientWidth,
        content: node.scrollWidth,
        height: node.clientHeight,
        labelHeight: node.parentElement?.clientHeight ?? 0,
      }));
      if (width !== 320) expect(size.width).toBeGreaterThan(0);
      if (width !== 320)
        expect(
          size.content,
          `The complete model prompt fits at ${width}px`,
        ).toBeLessThanOrEqual(size.width);
      expect(size.height).toBeLessThanOrEqual(size.labelHeight);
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
    const changeAgent = page.getByRole('button', {
      name: 'Choose another agent',
    });
    await check(changeAgent).toBeVisible();
    const reason = page.locator('.start-composer__alert[role="status"]');
    await check(reason).toContainText(
      'Workshop has no model for this agent. Set one up there.',
    );
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const textLeft = await field.evaluate(
        (node) =>
          node.getBoundingClientRect().left +
          Number.parseFloat(getComputedStyle(node).paddingLeft),
      );
      const reasonLeft = await reason.evaluate((node) => {
        const range = document.createRange();
        range.selectNodeContents(node.firstChild!);
        return range.getBoundingClientRect().left;
      });
      expect(Math.abs(reasonLeft - textLeft)).toBeLessThanOrEqual(1);
    }
    await check(start).toBeDisabled();
    await changeAgent.click();
    const agents = page.getByRole('dialog', { name: 'Choose agent' });
    await check(agents.getByRole('button', { name: /^Writer/ })).toBeEnabled();
    await agents.getByRole('button', { name: 'Close agent list' }).click();
    await check(agents).toBeHidden();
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
