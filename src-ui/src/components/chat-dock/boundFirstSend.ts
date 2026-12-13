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
 * Make the first send and report its verdict, once.
 *
 * `verified` only for a send Station admitted: the send answered `true`.
 * "Accepted" on the admission callback also covers a message whose answer never
 * came and that was kept in the outbox for Station's delivery lookup, which is
 * custody and not admission, so the callback alone never verifies. A refusal
 * before the start, an unanswered send, a send never made and one that threw all
 * report `refused`.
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
  let status: FirstSendAdmission | undefined;
  try {
    const result = await send((next) => {
      status = next;
      // A refusal or an unknown outcome is final as soon as it is reported.
      if (next !== 'accepted') settle('refused');
    });
    settle(status === 'accepted' && result === true ? 'verified' : 'refused');
  } catch {
    // The send's own error is shown by the chat; here it only means no start.
    settle('refused');
  }
}
