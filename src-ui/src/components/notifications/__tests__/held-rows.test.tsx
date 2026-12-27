/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useHeldRows, useOnList } from '../held-rows';

const row = (key: string, text = key) => ({ key, item: text });

/** Whether somebody is on the list; most tests are about that case. */
let onList = true;

function mount(first: ReturnType<typeof row>[], settled = true) {
  return renderHook(
    (props: { rows: ReturnType<typeof row>[]; settled: boolean }) =>
      useHeldRows(props.rows, props.settled, () => onList),
    { initialProps: { rows: first, settled } },
  );
}

function setVisibility(state: DocumentVisibilityState) {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

const keys = (view: ReturnType<typeof mount>) =>
  view.result.current.rows.map(({ key }) => key);

afterEach(() => {
  onList = true;
  vi.restoreAllMocks();
});

test('a new row is counted, not inserted, until the person asks for it', () => {
  const view = mount([row('a'), row('b')]);
  view.rerender({ rows: [row('new'), row('a'), row('b')], settled: true });
  expect(keys(view)).toEqual(['a', 'b']);
  expect(view.result.current.waiting).toBe(1);

  act(() => view.result.current.showNew());
  expect(keys(view)).toEqual(['new', 'a', 'b']);
  expect(view.result.current.waiting).toBe(0);
});

test('a row its source drops keeps its place while somebody is on the list', () => {
  const view = mount([row('a'), row('b'), row('c')]);
  view.rerender({ rows: [row('c'), row('a')], settled: true });
  expect(view.result.current.rows).toEqual([
    { key: 'a', item: 'a', gone: false },
    { key: 'b', item: 'b', gone: true },
    { key: 'c', item: 'c', gone: false },
  ]);

  act(() => view.result.current.showNew());
  expect(keys(view)).toEqual(['c', 'a']);
});

test('a row that comes back is live again in the same place', () => {
  const view = mount([row('a'), row('b')]);
  view.rerender({ rows: [row('b')], settled: true });
  view.rerender({ rows: [row('b'), row('a', 'asked again')], settled: true });
  expect(view.result.current.rows).toEqual([
    { key: 'a', item: 'asked again', gone: false },
    { key: 'b', item: 'b', gone: false },
  ]);
  expect(view.result.current.waiting).toBe(0);
});

test('rows of the first reads all show, however they arrive', () => {
  const view = mount([row('b')], false);
  view.rerender({ rows: [row('a'), row('b')], settled: true });
  expect(keys(view)).toEqual(['a', 'b']);
  view.rerender({ rows: [row('late'), row('a'), row('b')], settled: true });
  expect(keys(view)).toEqual(['a', 'b']);
});

test('with nobody on the list a new row simply appears and one that is over leaves', () => {
  const view = mount([row('a'), row('b'), row('c')]);
  onList = false;
  view.rerender({ rows: [row('new'), row('a'), row('c')], settled: true });
  expect(view.result.current.rows).toEqual([
    { key: 'new', item: 'new', gone: false },
    { key: 'a', item: 'a', gone: false },
    { key: 'c', item: 'c', gone: false },
  ]);
  expect(view.result.current.waiting).toBe(0);
});

test('a row that is over leaves by itself once the person has left the list', () => {
  vi.useFakeTimers();
  try {
    const view = mount([row('a'), row('b')]);
    view.rerender({ rows: [row('b')], settled: true });
    act(() => vi.advanceTimersByTime(3_000));
    expect(keys(view)).toEqual(['a', 'b']);
    onList = false;
    act(() => vi.advanceTimersByTime(1_000));
    expect(keys(view)).toEqual(['b']);
  } finally {
    vi.useRealTimers();
  }
});

test('an answer that was typed keeps the person on the list', () => {
  const list = document.createElement('div');
  const field = list.appendChild(document.createElement('textarea'));
  const { result } = renderHook(() => useOnList({ current: list }));
  vi.spyOn(performance, 'now').mockReturnValue(60_000);
  expect(result.current()).toBe(false);
  field.value = 'Only the EU';
  expect(result.current()).toBe(true);
});

test('a waiting row comes in by itself once the person has left the list', () => {
  vi.useFakeTimers();
  try {
    const view = mount([row('a')]);
    view.rerender({ rows: [row('new'), row('a')], settled: true });
    act(() => vi.advanceTimersByTime(3_000));
    expect(keys(view)).toEqual(['a']);
    onList = false;
    act(() => vi.advanceTimersByTime(1_000));
    expect(keys(view)).toEqual(['new', 'a']);
  } finally {
    vi.useRealTimers();
  }
});

test('a page out of sight takes in everything', () => {
  const view = mount([row('a'), row('b')]);
  view.rerender({ rows: [row('new'), row('b')], settled: true });
  expect(keys(view)).toEqual(['a', 'b']);

  setVisibility('hidden');
  expect(keys(view)).toEqual(['new', 'b']);
  view.rerender({ rows: [row('newer'), row('b')], settled: true });
  expect(keys(view)).toEqual(['newer', 'b']);

  setVisibility('visible');
  view.rerender({ rows: [row('last'), row('newer'), row('b')], settled: true });
  expect(keys(view)).toEqual(['newer', 'b']);
});

test('the row a link asked for comes in at once, and only that opens the list', () => {
  const view = renderHook(
    ({ rows }: { rows: ReturnType<typeof row>[] }) =>
      useHeldRows(rows, true, () => onList, 'asked'),
    { initialProps: { rows: [row('a')] } },
  );
  view.rerender({ rows: [row('new'), row('a')] });
  expect(view.result.current.rows.map(({ key }) => key)).toEqual(['a']);
  view.rerender({ rows: [row('new'), row('asked'), row('a')] });
  expect(view.result.current.rows.map(({ key }) => key)).toEqual([
    'new',
    'asked',
    'a',
  ]);
  view.rerender({ rows: [row('newer'), row('asked'), row('a')] });
  expect(view.result.current.rows.map(({ key }) => key)).toEqual([
    'new',
    'asked',
    'a',
  ]);
});
