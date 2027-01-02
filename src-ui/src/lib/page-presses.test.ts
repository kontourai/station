/** @vitest-environment jsdom */
import { expect, test, vi } from 'vitest';
import { arrivedByTraversal, noteLocationCommitted } from './page-presses';

test('Back is known to every listener after this module, a chosen link is not Back', async () => {
  const heard: boolean[] = [];
  // Like the store: registered later, and it renders the arriving page.
  const arrive = () => heard.push(arrivedByTraversal());
  window.addEventListener('popstate', arrive);
  try {
    window.history.pushState(null, '', '/automations');
    window.dispatchEvent(new PopStateEvent('popstate'));
    window.history.back();
    await vi.waitFor(() => expect(heard).toEqual([false, true]));
    // The store commits a chosen link before it dispatches anything.
    noteLocationCommitted();
    expect(arrivedByTraversal()).toBe(false);
  } finally {
    window.removeEventListener('popstate', arrive);
  }
});
