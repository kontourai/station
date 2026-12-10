import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { MIN_TOUCH_TARGET_PX } from '../../../tests/helpers/touch-target';
import { deviceSettingsStub } from './device-settings-browser-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const fixture = `
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { ApprovalSheetProvider } from './src-ui/src/components/chat/ApprovalSheetProvider';
  import { MessageContent } from './src-ui/src/components/chat/message-bubble/MessageContent';

  const requests = ['first', 'second'].map((id) => ({
    type: 'tool-invocation', toolCallId: id, toolName: 'Bash',
    args: { command: 'echo ' + id, path: 'path-' + id + '-' + 'long'.repeat(70) },
    needsApproval: true, state: 'awaiting-approval', approvalId: id,
    approvalThreadId: 'thread', approvalEventId: 'approval-' + id,
    approvalToolName: 'Bash', approvalSessionGrant: 'tool',
  }));
  createRoot(document.getElementById('root')).render(
    <main style={{ padding: '16px' }}>
      <ApprovalSheetProvider requests={requests} reviewInPlace onApprove={async () => 'answered'}>
        <MessageContent contentParts={requests} textContent="" chatFontSize={16}
          showReasoning={false} showToolDetails={false} isStreamingMessage={false}
          onToolApproval={async () => 'answered'} />
      </ApprovalSheetProvider>
    </main>,
  );
`;

test('a grouped approval fits the phone, with one inline decision and reachable review controls', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture,
    [deviceSettingsStub],
    { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  );
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    const review = page.getByRole('button', { name: '1 of 2 · Review all' });
    const group = page.locator('.tool-call-batch');
    const allow = group.getByRole('button', {
      name: 'Allow once',
      exact: true,
    });
    await allow.waitFor();
    expect(await allow.count()).toBe(1);
    for (const control of [
      review,
      allow,
      group.getByRole('button', { name: 'Deny', exact: true }),
      group.getByRole('button', {
        name: 'Allow for this session',
        exact: true,
      }),
    ]) {
      const box = (await control.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      expect(box.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
    }
    const input = group.getByText(/path-first-longlong/);
    expect(
      await input.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(1);

    await review.tap();
    const sheet = page.getByRole('dialog', { name: 'Approvals (2)' });
    const alsoAllow = sheet.getByRole('button', { name: 'Allow all 2 once' });
    await alsoAllow.waitFor();
    await expect
      .poll(async () => (await alsoAllow.boundingBox())?.height ?? 0)
      .toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    expect(
      await sheet.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(1);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(390);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
