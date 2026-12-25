import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  LAST_OUTPUT_GRACE_MS,
  onExitAfterLastOutput,
} from '../child-last-output.js';

function endingChild() {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  let said = '';
  child.stdout.on('data', (chunk) => {
    said += chunk;
  });
  child.stderr.resume();
  const heard: Array<[number | null, string | null, string]> = [];
  onExitAfterLastOutput(
    child,
    [
      (closed) => child.stdout.once('close', closed),
      (closed) => child.stderr.once('close', closed),
    ],
    (code, signal) => heard.push([code, signal, said]),
  );
  return { child, heard };
}

describe('onExitAfterLastOutput', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const read = () => new Promise((resolve) => setImmediate(resolve));

  test('waits for what is read after the exit', async () => {
    const { child, heard } = endingChild();
    child.emit('exit', 1, null);
    expect(heard).toEqual([]);
    child.stdout.end('last words');
    await read();
    expect(heard).toEqual([]);
    child.stderr.end();
    await read();
    expect(heard).toEqual([[1, null, 'last words']]);
    vi.advanceTimersByTime(LAST_OUTPUT_GRACE_MS);
    expect(heard).toHaveLength(1);
  });

  test('is told at once when the output closed first', async () => {
    const { child, heard } = endingChild();
    child.stdout.end('all of it');
    child.stderr.end();
    await read();
    child.emit('exit', 0, null);
    expect(heard).toEqual([[0, null, 'all of it']]);
  });

  test('waits no longer than the limit for output something else holds open', async () => {
    const { child, heard } = endingChild();
    child.emit('exit', null, 'SIGKILL');
    vi.advanceTimersByTime(LAST_OUTPUT_GRACE_MS - 1);
    expect(heard).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(heard).toEqual([[null, 'SIGKILL', '']]);
    child.stdout.end('too late');
    child.stderr.end();
    await read();
    expect(heard).toHaveLength(1);
  });
});
