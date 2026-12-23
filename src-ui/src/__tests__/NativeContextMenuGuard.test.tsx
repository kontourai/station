/** @vitest-environment jsdom */

/**
 * The app-wide guard against the WebView's own context menu (Reload, and
 * Inspect Element in nightly and dev builds). Mounted for real and driven
 * with real `contextmenu` events on the document, with the Tauri runtime
 * marker present or absent.
 */

import {
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { selectTextAt } from './selection-stub';

const copied = vi.hoisted(() => [] as string[]);
vi.mock('../hooks/useCopyToClipboardToast', () => ({
  useCopyToClipboardToast: () => async (text: string) => {
    copied.push(text);
    return true;
  },
}));

const { NativeContextMenuGuard } = await import(
  '../components/NativeContextMenuGuard'
);

function setTauri(on: boolean) {
  if (on) {
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      value: {},
      configurable: true,
    });
  } else {
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  }
}

function rightClick(
  target: Element,
  { pointerType, ...init }: MouseEventInit & { pointerType?: string } = {},
): boolean {
  const event = createEvent.contextMenu(target, {
    button: 2,
    clientX: 40,
    clientY: 50,
    ...init,
  });
  // Chromium dispatches contextmenu as a PointerEvent; jsdom does not.
  if (pointerType)
    Object.defineProperty(event, 'pointerType', { value: pointerType });
  fireEvent(target, event);
  return event.defaultPrevented;
}

function renderPage(onLinkClick = vi.fn()) {
  render(
    <>
      <NativeContextMenuGuard />
      <p data-testid="plain">Plain text</p>
      <input aria-label="Field" />
      <a
        href="https://example.com/docs"
        onClick={(event) => {
          event.preventDefault();
          onLinkClick();
        }}
      >
        Docs
      </a>
    </>,
  );
  return { onLinkClick };
}

beforeEach(() => {
  copied.length = 0;
});

afterEach(() => {
  cleanup();
  setTauri(false);
  window.getSelection()?.removeAllRanges();
  vi.restoreAllMocks();
});

describe('in the desktop and mobile apps', () => {
  beforeEach(() => setTauri(true));

  test('an unclaimed right-click opens no WebView menu', () => {
    renderPage();
    expect(rightClick(screen.getByTestId('plain'))).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  test('an editable field keeps the native menu', () => {
    renderPage();
    expect(rightClick(screen.getByRole('textbox', { name: 'Field' }))).toBe(
      false,
    );
  });

  test('selected text keeps the native menu', () => {
    renderPage();
    const plain = screen.getByTestId('plain');
    selectTextAt(plain, { left: 0, top: 0, right: 100, bottom: 100 });
    expect(rightClick(plain)).toBe(false);
  });

  test('a selection elsewhere does not hand empty space to the native menu', () => {
    renderPage();
    const plain = screen.getByTestId('plain');
    selectTextAt(plain, { left: 300, top: 300, right: 400, bottom: 320 });
    expect(rightClick(plain)).toBe(true);
  });

  test('the keyboard menu key acts on a selection inside the focused target', () => {
    renderPage();
    const plain = screen.getByTestId('plain');
    selectTextAt(plain, { left: 300, top: 300, right: 400, bottom: 320 });
    expect(rightClick(plain, { button: 0, clientX: 0, clientY: 0 })).toBe(
      false,
    );
  });

  test('Shift+right-click reaches the native menu (Inspect Element)', () => {
    renderPage();
    expect(rightClick(screen.getByTestId('plain'), { shiftKey: true })).toBe(
      false,
    );
  });

  test('a menu a control already opened is left alone', () => {
    renderPage();
    const plain = screen.getByTestId('plain');
    plain.addEventListener('contextmenu', (event) => event.preventDefault());
    rightClick(plain);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  test("Android's long-press on text stays the platform's, so the word gets selected", () => {
    renderPage();
    const plain = screen.getByTestId('plain');
    // Chromium fires the long-press contextmenu before any selection exists.
    expect(rightClick(plain, { button: 0, pointerType: 'touch' })).toBe(false);
    expect(rightClick(plain, { button: 0, pointerType: 'pen' })).toBe(false);
    expect(rightClick(plain, { pointerType: 'mouse' })).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  test("Android's toolbar comes back after a selection-handle drag", () => {
    render(
      <>
        <NativeContextMenuGuard />
        <main data-testid="main">
          <p data-testid="reply">Selected words</p>
        </main>
      </>,
    );
    const main = screen.getByTestId('main');
    selectTextAt(screen.getByTestId('reply'), {
      left: 40,
      top: 100,
      right: 200,
      bottom: 120,
    });
    // As Android's WebView sends it when the drag ends (seen on an Android 17
    // emulator, #6811): no button, a mouse pointer type, a point 1px left of
    // the selection, on the container. Cancelling it hides the toolbar.
    const dragEnd = {
      button: -1,
      clientX: 39,
      clientY: 120,
      pointerType: 'mouse',
    };
    expect(rightClick(main, dragEnd)).toBe(false);
    // A real right-click at the same point is still Station's: no Reload menu.
    expect(rightClick(main, { ...dragEnd, button: 2 })).toBe(true);
    // And with nothing selected there is no toolbar to keep.
    window.getSelection()?.removeAllRanges();
    expect(rightClick(main, dragEnd)).toBe(true);
  });

  test('a long-press on a web link still gets the link menu, not the WebView one', () => {
    renderPage();
    expect(
      rightClick(screen.getByText('Docs'), { button: 0, pointerType: 'touch' }),
    ).toBe(true);
    screen.getByRole('menu', { name: 'Link actions' });
  });

  test('a web link gets Open link and Copy link, and Open is a click on it', () => {
    const { onLinkClick } = renderPage();
    expect(rightClick(screen.getByText('Docs'))).toBe(true);
    screen.getByRole('menu', { name: 'Link actions' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open link' }));
    expect(onLinkClick).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();

    rightClick(screen.getByText('Docs'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link' }));
    expect(copied).toEqual(['https://example.com/docs']);
  });

  test('an app-internal link gets no link menu (nothing to copy it to)', () => {
    render(
      <>
        <NativeContextMenuGuard />
        <a href={`${window.location.origin}/projects/alpha`}>Alpha</a>
      </>,
    );
    expect(rightClick(screen.getByText('Alpha'))).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  test('a checkbox is not a text field: no WebView menu', () => {
    render(
      <>
        <NativeContextMenuGuard />
        <input type="checkbox" aria-label="Pick" />
      </>,
    );
    expect(rightClick(screen.getByRole('checkbox', { name: 'Pick' }))).toBe(
      true,
    );
  });

  test('a menu the terminal already answered is left alone', () => {
    render(
      <>
        <NativeContextMenuGuard />
        <div className="station-terminal">
          <div data-testid="rows">$ ls</div>
        </div>
      </>,
    );
    // The terminal opens its own menu and cancels the event before it
    // reaches the document; the guard must not open the link menu as well.
    const rows = screen.getByTestId('rows');
    rows.addEventListener('contextmenu', (event) => event.preventDefault());
    expect(rightClick(rows)).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  test('Escape and a click away close the link menu', () => {
    renderPage();
    rightClick(screen.getByText('Docs'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    rightClick(screen.getByText('Docs'));
    fireEvent.click(screen.getByRole('button', { name: 'Close menu' }));
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('in a browser tab', () => {
  test('the browser keeps its own menu everywhere', () => {
    renderPage();
    expect(rightClick(screen.getByTestId('plain'))).toBe(false);
    expect(rightClick(screen.getByText('Docs'))).toBe(false);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
