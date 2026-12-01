/**
 * A chat started from "Sign in and start" holds one fact the Home that started
 * it is waiting for: whether Station admitted its first send. The engine is
 * recorded as the default for new chats only on that word, so a start Station
 * then refuses (the account moved, a proxy was chosen, the engine is not
 * ready) leaves no default behind.
 */

export type BoundStartVerdict = 'verified' | 'refused';
export type FirstSendAdmission = 'accepted' | 'not-invoked' | 'indeterminate';

/**
 * Make the first send and report its verdict, once. `verified` only for a send
 * Station admitted; a refusal before the start, an answer that never came, a
 * send that was never made and one that threw all report `refused`.
 */
export async function sendBoundFirstMessage(
  send: (onAdmission: (status: FirstSendAdmission) => void) => Promise<unknown>,
  report: (verdict: BoundStartVerdict) => void,
): Promise<void> {
  let reported = false;
  const settle = (verdict: BoundStartVerdict) => {
    if (reported) return;
    reported = true;
    report(verdict);
  };
  try {
    await send((status) =>
      settle(status === 'accepted' ? 'verified' : 'refused'),
    );
  } catch {
    // The send's own error is shown by the chat; here it only means no start.
  } finally {
    settle('refused');
  }
}
