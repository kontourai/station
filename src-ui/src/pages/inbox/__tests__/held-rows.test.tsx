/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useHeldRows } from '../held-rows';

const row = (key: string, text = key) => ({ key, item: text });

function mount(first: ReturnType<typeof row>[], settled = true) {
  return renderHook(
    (props: { rows: ReturnType<typeof row>[]; settled: boolean }) =>
      useHeldRows(props.rows, props.settled),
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

afterEach(() => vi.restoreAllMocks());

test('a new row is counted, not inserted, until the person asks for it', () => {
  const view = mount([row('a'), row('b')]);
  view.rerender({ rows: [row('new'), row('a'), row('b')], settled: true });
  expect(keys(view)).toEqual(['a', 'b']);
  expect(view.result.current.waiting).toBe(1);

  act(() => view.result.current.showNew());
  expect(keys(view)).toEqual(['new', 'a', 'b']);
  expect(view.result.current.waiting).toBe(0);
});

test('a row its source drops keeps its place until the new rows are shown', () => {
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

test('an empty list also waits, so nothing below it is pushed down', () => {
  const view = mount([]);
  view.rerender({ rows: [row('first')], settled: true });
  expect(keys(view)).toEqual([]);
  expect(view.result.current.waiting).toBe(1);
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
