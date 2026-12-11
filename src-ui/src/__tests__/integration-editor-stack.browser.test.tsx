import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const fixture = `
  import React, { useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
  import { NavigationProvider } from './src-ui/src/contexts/NavigationContext';
  import { ToolServerPage } from './src-ui/src/views/integrations/ToolServerPage';
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  window.fetch = async (input) => {
    const url = new URL(String(input), window.location.href);
    if (url.pathname === '/agents') return Response.json({ success: true, data: [] });
    throw new Error('Unexpected fixture request: ' + url.pathname);
  };
  function Panel() {
    const [dirty, setDirty] = useState(true);
    const [enabled, setEnabled] = useState(true);
    return (
      <ToolServerPage
        form={{id: 'reports', kind: 'mcp', enabled, tools: [{name:'read'}]}}
        isNew={false} locked={false} dirtyCount={dirty ? 1 : 0}
        savePending={false}
        advanced={<p>Address</p>}
        secrets={(
          <details>
            <summary>Secret bindings</summary>
            <div style={{height: 900}}>Binding settings</div>
          </details>
        )}
        message={null}
        onCheck={() => {}}
        onToggleEnabled={() => setEnabled((value) => !value)}
        onRemove={() => document.body.setAttribute('data-removed', 'yes')}
        onSave={() => setDirty(false)}
        onDiscard={() => setDirty(false)}
      />
    );
  }
  window.mount = () => {
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={client}>
        <NavigationProvider><Panel /></NavigationProvider>
      </QueryClientProvider>,
    );
  };
`;

test.each([1440, 390])(
  'Sign-in and secrets is inline and Save, Turn off and Remove stay clickable at %i px',
  async (width) => {
    const { browser, page, errors } = await scrollBrowserFixture(fixture);
    try {
      await page.addStyleTag({
        content: [
          '../index.css',
          '../views/page-layout.css',
          '../views/IntegrationsView.css',
        ]
          .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
          .join('\n'),
      });
      await page.setViewportSize({ width, height: width === 1440 ? 600 : 844 });
      await page.evaluate(() => Reflect.get(window, 'mount')());
      const section = page.getByRole('region', { name: 'Sign-in and secrets' });
      await section.getByText('Secret bindings').click();
      const protectedPosition = await section.evaluate(
        (element) => getComputedStyle(element).position,
      );
      expect(protectedPosition).not.toBe('absolute');
      if (width === 390) {
        const usedBy = await page
          .getByRole('region', { name: 'Used by' })
          .boundingBox();
        const tools = await page
          .getByRole('region', { name: 'Tools it provides' })
          .boundingBox();
        expect(usedBy!.y).toBeLessThan(tools!.y);
      }
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page
        .getByRole('button', { name: 'More tool server actions' })
        .click();
      await page.getByRole('menuitem', { name: 'Turn off' }).click();
      await page
        .getByRole('button', { name: 'Turn on', exact: true })
        .waitFor();
      await page
        .getByRole('button', { name: 'More tool server actions' })
        .click();
      await page.getByRole('menuitem', { name: 'Remove' }).click();
      expect(await page.locator('body').getAttribute('data-removed')).toBe(
        'yes',
      );
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);
