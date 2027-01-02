import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import ProcessProgressReporter, {
  observeProcessFiles,
} from '../lib/vitest-process-progress.mjs';

const first = { relativeModuleId: 'tests/first.test.ts' };
const second = { relativeModuleId: 'tests/second.test.ts' };

function fixture() {
  const child = new EventEmitter();
  const lines: string[] = [];
  const stop = observeProcessFiles(
    child,
    [first.relativeModuleId, second.relativeModuleId],
    (line: string) => lines.push(line),
  );
  const reporter = new ProcessProgressReporter({
    send: (event: unknown) => child.emit('message', event),
  });
  return { child, reporter, lines, stop };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test('times collection through completion independently and warns without interrupting either file', () => {
  const { reporter, lines, stop } = fixture();
  reporter.onTestModuleQueued(first);
  vi.advanceTimersByTime(290_000);
  reporter.onTestModuleQueued(second);
  vi.advanceTimersByTime(9999);
  expect(lines).toEqual([
    '[process-heavy] start tests/first.test.ts\n',
    '[process-heavy] start tests/second.test.ts\n',
  ]);
  vi.advanceTimersByTime(1);
  expect(lines.at(-1)).toBe(
    '[process-heavy] WARNING tests/first.test.ts still running after 5 minutes\n',
  );
  reporter.onTestModuleEnd(second);
  vi.advanceTimersByTime(300_000);
  reporter.onTestModuleEnd(first);
  expect(lines.slice(3)).toEqual([
    '[process-heavy] end tests/second.test.ts 10000ms\n',
    '[process-heavy] end tests/first.test.ts 600000ms\n',
  ]);
  stop();
});

test('ignores unplanned or duplicate events and never reports a killed file as finished', () => {
  const { reporter, lines, child, stop } = fixture();
  child.emit('message', null);
  reporter.onTestModuleQueued({ relativeModuleId: 'unplanned.test.ts' });
  reporter.onTestModuleEnd(second);
  reporter.onTestModuleQueued(first);
  reporter.onTestModuleQueued(first);
  stop();
  reporter.onTestModuleEnd(first);
  vi.advanceTimersByTime(300_000);
  expect(lines).toEqual(['[process-heavy] start tests/first.test.ts\n']);
  expect(child.listenerCount('message')).toBe(0);
});
