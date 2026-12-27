import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

test('channel readers and home context are clear before binding in a narrow Standing Agent inspector', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(`
    import {createRoot} from 'react-dom/client';
    import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
    import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
    import {StandingAgentInspector} from './src-ui/src/views/standing-agents/StandingAgentInspector';
    import './src-ui/src/views/standing-agents/standing-agents.css';
    import './src-ui/src/components/editor-controls.css';
    const scope = {apiBase:location.origin,authorityKey:'owner',isCurrent:()=>true};
    setClientCredentialResolver(()=>({origin:scope.apiBase,requestAuthority:scope}));
    const agent = {id:'brief',name:'Morning brief',agentSlug:'station',host:{kind:'local'},
      instructions:'Summarize changes.',memory:[],home:{started:true,conversationId:'home'},channels:[]};
    window.mount = () => createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>
        <main className="page page--full">
          <div style={{maxWidth:350}}>
            <StandingAgentInspector scope={scope} agent={agent} peers={[]} onDirty={()=>{}} onDelete={()=>{}} />
          </div>
        </main>
      </QueryClientProvider>);
  `);
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    const label = 'Discord · 1234567890123456789';
    const writes: string[] = [];
    let bound = false;
    await page.route(
      '**/api/orchestration/standing-agents/brief/*',
      (route) => {
        const request = route.request();
        const channels = request.url().endsWith('/channels');
        if (channels && request.method() !== 'GET') {
          writes.push(request.method());
          bound = request.method() === 'POST';
        }
        return route.fulfill({
          json: {
            success: true,
            data: channels
              ? [
                  {
                    kind: 'discord',
                    id: 'current',
                    label,
                    state: 'available',
                    bound,
                  },
                  {
                    kind: 'discord',
                    id: 'archived',
                    label: '1038828167617635000/1297942158690123456',
                    state: 'unauthorized',
                    bound: true,
                  },
                ]
              : [],
          },
        });
      },
    );
    await page.evaluate(() => (window as unknown as { mount(): void }).mount());
    const reach = page.getByRole('region', { name: 'Reach from' });
    const bind = reach.getByRole('button', {
      name: `Bind ${label}`,
      exact: true,
    });
    const notice = reach.getByText(/Everyone in the channel sees replies/);
    await bind.waitFor();
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
        document.body.dataset.theme = value;
      }, theme);
      for (const width of [320, 390, 1440]) {
        await page.setViewportSize({ width, height: 1000 });
        await bind.click({ trial: true });
        await bind.focus();
        expect(await notice.isVisible()).toBe(true);
        const action = (await bind.boundingBox())!;
        const name = (await reach.getByText(label).boundingBox())!;
        const status = (await reach.getByText('Available').boundingBox())!;
        expect(action.x).toBeGreaterThan(name.x + name.width);
        expect(action.y).toBeLessThan(status.y + status.height);
        expect(action.y + action.height).toBeGreaterThan(name.y);
        // A phone gives a finger 44px; a mouse gets the common button.
        if (width < 768) expect(action.height).toBeGreaterThanOrEqual(44);
        else expect(action.height).toBe(32);
        expect(action.x + action.width).toBeLessThanOrEqual(width);
        expect(
          await reach.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
        await reach.screenshot({
          path: resolve(
            `.surface/standing-agent-channels/${theme}-${width}.png`,
          ),
        });
      }
    }
    expect(writes).toEqual([]);
    await page.keyboard.press('Enter');
    await reach.getByText('Bound').waitFor();
    await reach.getByRole('button', { name: `Unbind ${label}` }).press('Enter');
    await bind.waitFor();
    expect(writes).toEqual(['POST', 'DELETE']);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 30000);
