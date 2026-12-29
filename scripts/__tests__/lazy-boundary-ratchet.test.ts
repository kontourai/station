import { spawnSync } from 'node:child_process';
import { describe, expect, test } from 'vitest';
import {
  countBareMounts,
  countPlainLazy,
  countUnansweredQuietParts,
  listScannedFiles,
  sum,
} from '../lazy-boundary-ratchet.mjs';

describe('lazy-boundary ratchet source matching', () => {
  const count = (source: string) =>
    countBareMounts(['surface.tsx'], () => source).reduce(
      (total, occurrence) => total + occurrence.count,
      0,
    );

  test.each([
    '<Suspense fallback={null}><LazySurface /></Suspense>',
    '<Suspense key={block.key} fallback={null}><LazySurface /></Suspense>',
    `<Suspense
       key={block.key}
       fallback = { null }
     ><LazySurface /></Suspense>`,
    '<Suspense fallback={null} key={block.key}><LazySurface /></Suspense>',
  ])('detects a null fallback regardless of attribute layout: %s', (source) => {
    expect(count(source)).toBe(1);
  });

  test('does not classify an explicit pending surface as bare', () => {
    expect(
      count(
        '<Suspense key={block.key} fallback={<Loading />}><LazySurface /></Suspense>',
      ),
    ).toBe(0);
  });
});

describe('late parts that do not come back by themselves', () => {
  const plain = (source: string, file = 'surface.tsx') =>
    sum(countPlainLazy([file], () => source));

  test('counts lazy() and React.lazy(), however they are written', () => {
    expect(plain("const A = lazy(() => import('./A'));")).toBe(1);
    expect(plain("const A = React.lazy(async () => import('./A'));")).toBe(1);
  });

  test('leaves the helpers that recover, and their owner, alone', () => {
    expect(
      plain(
        'routeLazy(() => a); renewableLazy(b); latePart(c); preloadableLazy(() => d); page.lazy(e);',
      ),
    ).toBe(0);
    expect(
      plain('lazy(() => load())', 'src-ui/src/components/LazyBoundary.tsx'),
    ).toBe(0);
  });
});

test('reads the files without markup as well', () => {
  expect(listScannedFiles()).toContain(
    'src-ui/src/components/chat-dock/useConversationWorkState.ts',
  );
});

describe('a part that shows nothing while it loads', () => {
  const quiet = (source: string) =>
    sum(countUnansweredQuietParts(['surface.tsx'], () => source));

  test('must say what stands there when its file does not arrive', () => {
    expect(
      quiet(`<LazyBoundary
        load={load}
        componentProps={{ onOpen: () => open(id) }}
        pending={null}
      />`),
    ).toBe(1);
    expect(quiet('<LazyBoundary load={load} componentProps={{}} />')).toBe(1);
    expect(
      quiet('<LazyBoundary<Props<Part>> load={load} pending={null} />'),
    ).toBe(1);
  });

  test.each([
    ['nothing, on purpose', 'unavailable={() => null}'],
    ['nothing, in a word', 'quiet'],
    ['its window', "opens={{ title: 'Help', closeLabel: 'Close help' }}"],
    ['its own name', "surface={{ id: 'help', label: 'help' }}"],
  ])('is answered by %s, wherever it is written', (_what, answer) => {
    expect(
      quiet(
        `<LazyBoundary ${answer} pending={null} componentProps={{ a: () => b > c }} />`,
      ),
    ).toBe(0);
    expect(quiet(`<LazyBoundary pending={null} load={load} ${answer} />`)).toBe(
      0,
    );
  });

  test('is not one that shows a placeholder', () => {
    expect(quiet('<LazyBoundary load={load} pending={<Skeleton />} />')).toBe(
      0,
    );
    expect(
      quiet('<LazyBoundary<Props<Part>> load={load} pending={<Skeleton />} />'),
    ).toBe(0);
  });
});

test('the gate accepts this repository as a real child process', () => {
  const result = spawnSync(
    process.execPath,
    ['scripts/lazy-boundary-ratchet.mjs'],
    { encoding: 'utf8', windowsHide: true },
  );
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
}, 30_000);
