import { expect, test } from 'vitest';
import { scrollBrowserFixture } from '../../../__tests__/scroll-browser-fixture';

// Hold the content height change until after the reader has reached the end.
// The live Task journey uses Markdown, whose chunk may already be cached.
test('End follows the last loaded message through reflow until the reader moves or new messages arrive', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(`
    import React, {useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {GuestTaskHistory} from './src-ui/src/views/account/GuestTaskHistory';
    import './src-ui/src/views/account/account-entry.css';
    function App() {
      const [height, setHeight] = useState(700);
      const [seq, setSeq] = useState(1);
      return <>
        <button onClick={() => setHeight(h => h + 200)}>Expand message</button>
        <button onClick={() => setSeq(2)}>Add reply</button>
        <GuestTaskHistory tab="Chat" onSelect={() => {}} latest={seq} through={seq}>
          <div>
            <p style={{height}}>Checklist</p>
            {seq === 2 && <p style={{height: 240}}>Reply</p>}
          </div>
        </GuestTaskHistory>
      </>;
    }
    createRoot(document.getElementById('root')).render(<App/>);
  `);
  try {
    const history = page.getByRole('region', { name: 'Task messages' });
    const gap = () =>
      history.evaluate(
        (el) => el.scrollHeight - el.clientHeight - el.scrollTop,
      );
    const expand = async () => {
      const before = await history.evaluate((el) => el.scrollHeight);
      await page.getByRole('button', { name: 'Expand message' }).click();
      await expect
        .poll(() => history.evaluate((el) => el.scrollHeight))
        .toBeGreaterThan(before);
      // Give the resized content a paint before checking where it left us.
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
    };
    const jump = page.getByRole('button', { name: 'New messages' });
    expect(await gap()).toBeGreaterThan(100);
    await history.press('End');
    await expect.poll(gap).toBe(0);
    await expand();
    expect(await gap()).toBe(0);
    await page.getByRole('button', { name: 'Add reply' }).click();
    await expect.poll(() => jump.isVisible()).toBe(true);
    expect(await gap()).toBeGreaterThan(100);
    await jump.click();
    await expand();
    expect(await gap()).toBe(0);
    await history.press('Home');
    const top = () => history.evaluate((el) => el.scrollTop);
    await expect.poll(top).toBe(0);
    await expand();
    expect(await top()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
