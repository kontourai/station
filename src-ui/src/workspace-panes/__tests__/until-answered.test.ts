// @vitest-environment jsdom
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from 'vitest';
import {
  askWhoIsHere,
  raiseAccessDoubt,
  settleAccessDoubt,
} from '../../lib/accessDoubt';
import { publishStationAnswers } from '../../lib/stationOnline';
import { untilAnswered } from '../until-answered';

const MINUTE = 60_000;
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function start(send: () => Promise<string>) {
  const stop = new AbortController();
  let meant = true;
  const ended = vi.fn();
  void untilAnswered({
    send,
    isRefusal: (error) => error === 'no',
    stillMeant: () => meant,
    stop: stop.signal,
    answerWithinMs: 20_000,
  }).then(ended);
  return {
    ended,
    stop: () => stop.abort(),
    noLongerMeant: () => {
      meant = false;
    },
  };
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

test('waits longer from try to try, then steadily', async () => {
  const at: number[] = [];
  const begun = Date.now();
  start(async () => {
    at.push((Date.now() - begun) / 1_000);
    throw 'lost';
  });
  await pass(100_000);
  expect(at).toEqual([0, 1, 4, 12, 32, 62, 92]);
});

test('a try that never answers makes room for the next one', async () => {
  const send = vi
    .fn<() => Promise<string>>()
    .mockReturnValueOnce(new Promise(() => {}))
    .mockResolvedValueOnce('there');
  const { ended } = start(send);
  await pass(20_000);
  expect(send).toHaveBeenCalledOnce();
  await pass(1_000);
  expect(ended).toHaveBeenCalledWith({
    kind: 'answered',
    value: 'there',
    first: false,
  });
});

test('says whether a no answered the first try', async () => {
  const straight = start(vi.fn().mockRejectedValue('no'));
  await pass(0);
  expect(straight.ended).toHaveBeenCalledWith({
    kind: 'refused',
    error: 'no',
    first: true,
  });
  const later = start(
    vi.fn().mockRejectedValueOnce('lost').mockRejectedValueOnce('no'),
  );
  await pass(1_000);
  expect(later.ended).toHaveBeenCalledWith({
    kind: 'refused',
    error: 'no',
    first: false,
  });
});

test('tries again at once when the connection is back', async () => {
  const send = vi.fn().mockRejectedValueOnce('lost').mockResolvedValue('there');
  const { ended } = start(send);
  await pass(10);
  window.dispatchEvent(new Event('online'));
  await pass(0);
  expect(ended).toHaveBeenCalledOnce();
});

test('without internet it still sends to a Station that answers', async () => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const send = vi.fn().mockResolvedValue('there');
  start(send);
  await pass(0);
  expect(send).toHaveBeenCalledOnce();
  online.mockRestore();
});

test('sends nothing while offline', async () => {
  publishStationAnswers(false);
  onTestFinished(() => publishStationAnswers(true));
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const send = vi.fn().mockResolvedValue('there');
  start(send);
  await pass(MINUTE);
  expect(send).not.toHaveBeenCalled();
  online.mockReturnValue(true);
  window.dispatchEvent(new Event('online'));
  await pass(0);
  expect(send).toHaveBeenCalledOnce();
});

test('ends after ten minutes', async () => {
  const send = vi.fn().mockRejectedValue('lost');
  const { ended } = start(send);
  await pass(11 * MINUTE);
  expect(ended).toHaveBeenCalledWith({
    kind: 'unanswered',
    lastError: 'lost',
  });
  const tries = send.mock.calls.length;
  await pass(60 * MINUTE);
  expect(send).toHaveBeenCalledTimes(tries);
});

test('a phone waking up hours later sends nothing old', async () => {
  const send = vi.fn().mockRejectedValue('lost');
  const { ended } = start(send);
  await pass(0);
  // Asleep: the clock went on, the timers did not.
  vi.setSystemTime(Date.now() + 3 * 60 * MINUTE);
  window.dispatchEvent(new Event('online'));
  await pass(MINUTE);
  expect(send).toHaveBeenCalledOnce();
  expect(ended).toHaveBeenCalledWith({
    kind: 'unanswered',
    lastError: 'lost',
  });
});

test('stops when told to, and when it is no longer meant', async () => {
  const send = vi.fn().mockRejectedValue('lost');
  const one = start(send);
  await pass(0);
  one.stop();
  await pass(0);
  expect(one.ended).toHaveBeenCalledWith({
    kind: 'unanswered',
    lastError: 'lost',
  });
  const two = start(send);
  await pass(0);
  two.noLongerMeant();
  await pass(MINUTE);
  expect(two.ended).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledTimes(2);
});

test('no try while it is open who is here, and the next one right after', async () => {
  const send = vi.fn(async () => {
    throw 'lost';
  });
  start(send);
  await pass(0);
  const known = askWhoIsHere();
  await pass(60_000);
  // The cover takes over from the first question without a gap.
  raiseAccessDoubt();
  known();
  await pass(60_000);
  expect(send).toHaveBeenCalledOnce();
  settleAccessDoubt('');
  await pass(0);
  expect(send).toHaveBeenCalledTimes(2);
});

test('news during a try does not cut it short', async () => {
  const send = vi.fn(() => new Promise<string>(() => {}));
  start(send);
  askWhoIsHere()();
  await pass(19_000);
  expect(send).toHaveBeenCalledOnce();
});

test('ten minutes of not knowing who is here end it', async () => {
  const send = vi.fn(async () => {
    throw 'lost';
  });
  const { ended } = start(send);
  await pass(0);
  const known = askWhoIsHere();
  await pass(11 * MINUTE);
  expect(ended).toHaveBeenCalledWith({
    kind: 'unanswered',
    lastError: 'lost',
  });
  known();
  await pass(MINUTE);
  expect(send).toHaveBeenCalledOnce();
});
