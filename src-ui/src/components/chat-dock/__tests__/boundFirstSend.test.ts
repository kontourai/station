import { describe, expect, test, vi } from 'vitest';
import { sendBoundFirstMessage } from '../boundFirstSend';

describe('sendBoundFirstMessage: the verdict a held start waits for', () => {
  test('an admitted first send reports verified, once', async () => {
    const report = vi.fn();
    await sendBoundFirstMessage(async (admit) => {
      admit('accepted');
      return true;
    }, report);
    expect(report).toHaveBeenCalledExactlyOnceWith('verified');
  });

  test('a message kept in the outbox for a lookup is custody, not admission: it reports refused', async () => {
    const report = vi.fn();
    // The send reports "accepted" (the outbox holds it) and answers false.
    await sendBoundFirstMessage(async (admit) => {
      admit('accepted');
      return false;
    }, report);
    expect(report).toHaveBeenCalledExactlyOnceWith('refused');
  });

  test.each(['not-invoked', 'indeterminate'] as const)(
    'a first send answered %s reports refused, and a late accepted changes nothing',
    async (status) => {
      const report = vi.fn();
      await sendBoundFirstMessage(async (admit) => {
        admit(status);
        admit('accepted');
        return false;
      }, report);
      expect(report).toHaveBeenCalledExactlyOnceWith('refused');
    },
  );

  test('a send that was never made, or that threw, reports refused', async () => {
    const never = vi.fn();
    await sendBoundFirstMessage(async () => undefined, never);
    expect(never).toHaveBeenCalledExactlyOnceWith('refused');
    const thrown = vi.fn();
    await sendBoundFirstMessage(async () => {
      throw new Error('boom');
    }, thrown);
    expect(thrown).toHaveBeenCalledExactlyOnceWith('refused');
  });
});
