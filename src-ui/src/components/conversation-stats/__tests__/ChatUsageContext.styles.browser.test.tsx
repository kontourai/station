import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { scrollBrowserFixture } from '../../../__tests__/scroll-browser-fixture';

// In the app the compaction control is its own chunk with its own styles;
// bundled here it would carry them in, so it stays out, as when it has not
// loaded yet.
const withoutCompaction: Plugin = {
  name: 'without-compaction',
  setup(builder) {
    builder.onResolve({ filter: /\/ChatUsageCompaction$/ }, () => ({
      path: 'compaction',
      namespace: 'without-compaction',
    }));
    builder.onLoad({ filter: /.*/, namespace: 'without-compaction' }, () => ({
      contents: 'export default function Compaction() { return null; }',
      loader: 'js',
    }));
  },
};

// The fixture bundles only what this entry imports, so the page carries the
// meter's own stylesheets and none of the lazily loaded totals
// (ConversationUsage and its sheet), as Details does when it opens.
test('the context breakdown is laid out by the meter’s own styles, before any lazy totals load', async () => {
  const { page, browser, errors } = await scrollBrowserFixture(
    `
    import {ChatContextMeter} from './src-ui/src/components/conversation-stats/ChatUsageContext';
    import {createRoot} from 'react-dom/client';
    createRoot(document.getElementById('root')).render(
      <div style={{width: 358}}>
        <ChatContextMeter
          percentage={62}
          contextTokens={124000}
          contextWindow={200000}
          engineName="Codex"
          stats={{
            measurement: {source: 'station-memory'},
            userMessageTokens: 30000,
            assistantMessageTokens: 50000,
            systemPromptTokens: 20000,
            mcpServerTokens: 10000,
            contextFilesTokens: 14000,
          }}
        />
      </div>
    );
  `,
    [withoutCompaction],
    { viewport: { width: 390, height: 844 } },
  );
  try {
    expect(errors).toEqual([]);
    const parts = page.locator('.chat-usage-context__parts');
    await parts.waitFor();
    const layout = await parts.evaluate((element) => {
      const meter = element.querySelector('meter');
      const cell = meter?.closest('dd');
      if (!meter || !cell) return null;
      return {
        list: getComputedStyle(element).display,
        cell: getComputedStyle(cell).display,
        margin: getComputedStyle(cell).marginInlineStart,
        meter: Math.round(meter.getBoundingClientRect().width),
        width: Math.round(cell.getBoundingClientRect().width),
        loaded: [...document.styleSheets].some((sheet) =>
          [...sheet.cssRules].some((rule) =>
            rule.cssText.includes('conversation-usage__table'),
          ),
        ),
      };
    });
    expect(layout).toMatchObject({
      list: 'grid',
      cell: 'grid',
      margin: '0px',
      // The lazy totals' sheet is absent, so the rules above are the meter's.
      loaded: false,
    });
    // Each part's bar spans its row instead of running into its figure.
    expect(layout?.meter).toBe(layout?.width);
  } finally {
    await browser.close();
  }
});
