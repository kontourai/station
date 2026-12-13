/**
 * @vitest-environment jsdom
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { ResizeEdge, type ResizeEdgeProps } from '../components/ResizeEdge';
import {
  clampResize,
  dragSize,
  keyboardSize,
  RESIZE_KEY_STEP,
  RESIZE_KEY_STEP_LARGE,
} from '../components/resize-edge';

function withPointerCapture(el: Element) {
  Object.assign(el, {
    setPointerCapture: vi.fn(),
    hasPointerCapture: vi.fn(() => true),
    releasePointerCapture: vi.fn(),
  });
  return el as HTMLElement & {
    setPointerCapture: ReturnType<typeof vi.fn>;
    releasePointerCapture: ReturnType<typeof vi.fn>;
  };
}

/** Frames queue instead of running, so coalescing is observable. */
function installControllableRaf() {
  const pending = new Map<number, FrameRequestCallback>();
  let nextId = 1;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = nextId++;
    pending.set(id, callback);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    pending.delete(id);
  });
  return {
    pendingFrameCount: () => pending.size,
    flush: () => {
      const callbacks = [...pending.values()];
      pending.clear();
      for (const callback of callbacks) callback(0);
    },
  };
}

describe('resize-edge arithmetic', () => {
  test('clamps to the bounds and never lets a small window push under the minimum', () => {
    expect(clampResize(100, 200, 600)).toBe(200);
    expect(clampResize(900, 200, 600)).toBe(600);
    expect(clampResize(400, 200, 600)).toBe(400);
    expect(clampResize(500, 280, 120)).toBe(280);
  });

  test('an end edge grows to the right and a start edge grows to the left', () => {
    const base = { startSize: 300, startX: 300, min: 100, max: 900 };
    expect(dragSize({ ...base, clientX: 350, edge: 'end' })).toBe(350);
    expect(dragSize({ ...base, clientX: 350, edge: 'start' })).toBe(250);
    expect(dragSize({ ...base, clientX: 250, edge: 'start' })).toBe(350);
  });

  test('arrows step 16px, Shift steps 64px, and the arrow pointing outward grows', () => {
    const base = { current: 300, min: 100, max: 900 };
    expect(
      keyboardSize({
        ...base,
        key: 'ArrowRight',
        shiftKey: false,
        edge: 'end',
      }),
    ).toBe(300 + RESIZE_KEY_STEP);
    expect(
      keyboardSize({ ...base, key: 'ArrowLeft', shiftKey: true, edge: 'end' }),
    ).toBe(300 - RESIZE_KEY_STEP_LARGE);
    expect(
      keyboardSize({
        ...base,
        key: 'ArrowLeft',
        shiftKey: false,
        edge: 'start',
      }),
    ).toBe(300 + RESIZE_KEY_STEP);
    expect(
      keyboardSize({ ...base, key: 'a', shiftKey: false, edge: 'end' }),
    ).toBeNull();
  });
});

function Harness(
  props: Partial<ResizeEdgeProps> & { initial?: number; log?: string[] },
) {
  const { initial = 300, log, ...rest } = props;
  const [size, setSize] = useState(initial);
  return (
    <ResizeEdge
      label="Resize panel"
      size={size}
      min={200}
      max={600}
      defaultSize={320}
      edge="end"
      onResize={(px) => {
        log?.push(`resize:${px}`);
        setSize(px);
      }}
      onCommit={(px) => {
        log?.push(`commit:${px}`);
        setSize(px);
      }}
      {...rest}
    />
  );
}

describe('ResizeEdge', () => {
  let raf: ReturnType<typeof installControllableRaf>;
  beforeEach(() => {
    raf = installControllableRaf();
  });

  /** One pointer move, delivered at its frame. */
  const move = (clientX: number, pointerId = 1) => {
    fireEvent.pointerMove(window, { pointerId, clientX });
    raf.flush();
  };

  test('is a named vertical separator with its value, bounds and focus stop', () => {
    render(<Harness />);
    const edge = screen.getByRole('separator', { name: 'Resize panel' });
    expect(edge.getAttribute('aria-orientation')).toBe('vertical');
    expect(edge.getAttribute('aria-valuenow')).toBe('300');
    expect(edge.getAttribute('aria-valuemin')).toBe('200');
    expect(edge.getAttribute('aria-valuemax')).toBe('600');
    expect(edge.getAttribute('tabindex')).toBe('0');
  });

  test('a pointer drag resizes live, then commits the final width once', () => {
    const log: string[] = [];
    const onDragStart = vi.fn();
    const onDragStateChange = vi.fn();
    render(
      <Harness
        log={log}
        onDragStart={onDragStart}
        onDragStateChange={onDragStateChange}
      />,
    );
    const edge = withPointerCapture(screen.getByRole('separator'));

    fireEvent.pointerDown(edge, { pointerId: 3, clientX: 300 });
    move(340, 3);
    move(380, 3);
    fireEvent.pointerUp(window, { pointerId: 3, clientX: 380 });

    expect(onDragStart).toHaveBeenCalledOnce();
    expect(onDragStateChange.mock.calls).toEqual([[true], [false]]);
    expect(edge.setPointerCapture).toHaveBeenCalledWith(3);
    expect(edge.releasePointerCapture).toHaveBeenCalledWith(3);
    expect(log).toEqual(['resize:340', 'resize:380', 'commit:380']);
  });

  test('a drag is clamped to the minimum and the maximum', () => {
    const log: string[] = [];
    render(<Harness log={log} />);
    const edge = withPointerCapture(screen.getByRole('separator'));

    fireEvent.pointerDown(edge, { pointerId: 1, clientX: 300 });
    move(5000, 1);
    move(-5000, 1);
    fireEvent.pointerUp(window, { pointerId: 1, clientX: -5000 });

    expect(log).toEqual(['resize:600', 'resize:200', 'commit:200']);
  });

  test('the max bound is read when the drag runs, so a resized window applies', () => {
    let max = 400;
    const log: string[] = [];
    render(<Harness log={log} max={() => max} />);
    const edge = withPointerCapture(screen.getByRole('separator'));

    fireEvent.pointerDown(edge, { pointerId: 1, clientX: 300 });
    move(900, 1);
    max = 500;
    move(900, 1);
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 900 });

    expect(log).toEqual(['resize:400', 'resize:500', 'commit:500']);
  });

  test('a start edge grows as the pointer moves left', () => {
    const log: string[] = [];
    render(<Harness log={log} edge="start" />);
    const edge = withPointerCapture(screen.getByRole('separator'));

    fireEvent.pointerDown(edge, { pointerId: 1, clientX: 700 });
    move(640, 1);
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 640 });

    expect(log).toEqual(['resize:360', 'commit:360']);
  });

  test('pointerToSize makes the pointer position the size, and applies it on the first frame', () => {
    const log: string[] = [];
    render(
      <Harness
        log={log}
        edge="start"
        pointerToSize={(x) => 1200 - x}
        max={() => 720}
      />,
    );
    const edge = withPointerCapture(screen.getByRole('separator'));

    fireEvent.pointerDown(edge, { pointerId: 1, clientX: 900 });
    move(800, 1);
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 800 });

    expect(log).toEqual(['resize:300', 'resize:400', 'commit:400']);
  });

  test('moves queued in one frame coalesce to one resize, and release still commits the last one', () => {
    const log: string[] = [];
    render(<Harness log={log} />);
    const edge = withPointerCapture(screen.getByRole('separator'));

    fireEvent.pointerDown(edge, { pointerId: 1, clientX: 300 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 320 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 340 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 360 });
    expect(raf.pendingFrameCount()).toBe(1);
    expect(log).toEqual([]);
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 360 });

    expect(log).toEqual(['commit:360']);
  });

  test('another pointer and a non-primary button do not move or start the drag', () => {
    const onDragStart = vi.fn();
    const log: string[] = [];
    render(<Harness log={log} onDragStart={onDragStart} />);
    const edge = withPointerCapture(screen.getByRole('separator'));

    fireEvent.pointerDown(edge, { pointerId: 1, clientX: 300, button: 2 });
    expect(onDragStart).not.toHaveBeenCalled();

    fireEvent.pointerDown(edge, { pointerId: 1, clientX: 300 });
    move(500, 9);
    fireEvent.pointerUp(window, { pointerId: 9, clientX: 500 });
    expect(log).toEqual([]);
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 300 });
  });

  test('lost pointer capture ends the drag and commits', () => {
    const onDragStateChange = vi.fn();
    const log: string[] = [];
    render(<Harness log={log} onDragStateChange={onDragStateChange} />);
    const edge = withPointerCapture(screen.getByRole('separator'));

    fireEvent.pointerDown(edge, { pointerId: 1, clientX: 300 });
    move(350, 1);
    fireEvent(edge, new PointerEvent('lostpointercapture', { pointerId: 9 }));
    expect(log).toEqual(['resize:350']);
    fireEvent(edge, new PointerEvent('lostpointercapture', { pointerId: 1 }));

    expect(log).toEqual(['resize:350', 'commit:350']);
    expect(onDragStateChange).toHaveBeenLastCalledWith(false);
  });

  test('unmounting mid-drag still ends it', () => {
    const onDragStateChange = vi.fn();
    const { unmount } = render(
      <Harness onDragStateChange={onDragStateChange} />,
    );
    const edge = withPointerCapture(screen.getByRole('separator'));

    fireEvent.pointerDown(edge, { pointerId: 1, clientX: 300 });
    unmount();

    expect(onDragStateChange).toHaveBeenLastCalledWith(false);
  });

  test('arrow keys resize by 16px and Shift by 64px, committing each press', () => {
    const log: string[] = [];
    render(<Harness log={log} />);
    const edge = screen.getByRole('separator');

    fireEvent.keyDown(edge, { key: 'ArrowRight' });
    fireEvent.keyDown(edge, { key: 'ArrowRight', shiftKey: true });
    fireEvent.keyDown(edge, { key: 'ArrowLeft' });

    expect(log).toEqual([
      'resize:316',
      'commit:316',
      'resize:380',
      'commit:380',
      'resize:364',
      'commit:364',
    ]);
    expect(edge.getAttribute('aria-valuenow')).toBe('364');
  });

  test('keys stop at the bounds; Home and End jump to them; other keys are left alone', () => {
    const log: string[] = [];
    render(<Harness log={log} initial={590} />);
    const edge = screen.getByRole('separator');

    fireEvent.keyDown(edge, { key: 'ArrowRight', shiftKey: true });
    fireEvent.keyDown(edge, { key: 'Home' });
    fireEvent.keyDown(edge, { key: 'End' });
    const other = fireEvent.keyDown(edge, { key: 'Tab' });

    expect(log).toEqual([
      'resize:600',
      'commit:600',
      'resize:200',
      'commit:200',
      'resize:600',
      'commit:600',
    ]);
    // A Tab is not ours to swallow.
    expect(other).toBe(true);
  });

  test('double-click restores the default width and commits it', () => {
    const log: string[] = [];
    render(<Harness log={log} initial={500} />);

    fireEvent.doubleClick(screen.getByRole('separator'));

    expect(log).toEqual(['resize:320', 'commit:320']);
  });

  test('a default outside the bounds is clamped before it is committed', () => {
    const log: string[] = [];
    render(<Harness log={log} defaultSize={50} />);

    fireEvent.doubleClick(screen.getByRole('separator'));

    expect(log).toEqual(['resize:200', 'commit:200']);
  });
});
