/**
 * @vitest-environment jsdom
 */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { act, StrictMode, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { DialogHistoryHostBoundary } from '../components/DialogHistoryHost';
import { registerDialogHistory } from '../components/dialog-history';
import {
  ResponsiveDialogCloseButton,
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
  ResponsiveSurfaceActions,
} from '../components/ResponsiveDialogSurface';
import { deviceSettingsStore } from '../lib/device-settings-store';
import {
  entryState,
  flushHistoryTraversals,
  reportHistoryPositions,
} from './fixtures/history-traversals';

class FakeViewport extends EventTarget {
  height = 700;
  offsetTop = 0;
}

function setMobileViewport(matches: boolean, viewport = new FakeViewport()) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockReturnValue({
      matches,
      media: '(max-width: 768px)',
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
  Object.defineProperty(window, 'visualViewport', {
    configurable: true,
    value: viewport,
  });
  return viewport;
}

afterEach(async () => {
  vi.restoreAllMocks();
  // A test that ends with a dialog open unmounts it here, and that unmount
  // folds its layer by travelling back. Let the traversal land now: the next
  // test's `replaceState` would otherwise cancel it in jsdom, stranding the
  // dialog-history module's one-shot popstate suppression, which then
  // swallows that test's first real Back.
  cleanup();
  await flushHistoryTraversals();
  vi.unstubAllGlobals();
});

async function nextFocusFrame() {
  await act(async () => {
    await new Promise(requestAnimationFrame);
  });
}

function PickerComposer() {
  const draft = useRef<HTMLTextAreaElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<'models' | 'files' | null>(null);
  return (
    <>
      <textarea ref={draft} aria-label="Message" />
      <button type="button" onClick={() => setOpen('files')}>
        Files
      </button>
      <button ref={trigger} type="button" onClick={() => setOpen('models')}>
        Agent & model
      </button>
      {open === 'files' && (
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="Files"
          onClose={() => setOpen(null)}
        >
          Files
        </ResponsiveDialogSurface>
      )}
      {open === 'models' && (
        <ResponsiveDialogSurface
          layer="popover"
          ariaLabel="Picker"
          anchorRef={trigger}
          returnFocusTarget={trigger.current}
          composerTextareaRef={draft}
          initialFocusPolicy="desktop"
          preserveComposerFocus
          onClose={() => setOpen(null)}
        >
          Models
        </ResponsiveDialogSurface>
      )}
    </>
  );
}

function HistoryPicker() {
  const [open, setOpen] = useState(true);
  const close = () => setOpen(false);
  return open ? (
    <ResponsiveDialogSurface
      layer="dialog"
      ariaLabel="History picker"
      onClose={close}
    >
      <button type="button" onClick={close}>
        Done
      </button>
    </ResponsiveDialogSurface>
  ) : null;
}

/** Every landing: where, and the entry's state as the history owner left it. */
function recordPopStates() {
  const landed: string[] = [];
  const states: Array<Record<string, unknown> | null> = [];
  const onPopState = () => {
    landed.push(window.location.pathname);
    states.push(window.history.state ?? null);
  };
  window.addEventListener('popstate', onPopState);
  return {
    landed,
    states,
    stop: () => window.removeEventListener('popstate', onPopState),
  };
}

beforeEach(() => {
  window.history.replaceState({}, '', '/dialog-test');
});

describe('ResponsiveDialogSurface', () => {
  test('provides one accessible 44px close-control contract', () => {
    const onClick = vi.fn();
    render(
      <ResponsiveDialogCloseButton label="Close example" onClick={onClick} />,
    );

    const close = screen.getByRole('button', { name: 'Close example' });
    expect(close.classList.contains('responsive-dialog-close')).toBe(true);
    expect(close.getAttribute('type')).toBe('button');
    expect(close.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
    fireEvent.click(close);
    expect(onClick).toHaveBeenCalledOnce();
  });

  test('#4403: a closed surface keeps its content but is no dialog', () => {
    setMobileViewport(true);
    function Sheet() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open tools
          </button>
          <ResponsiveDialogSurface
            open={open}
            layer="dialog"
            ariaLabel="Tools"
            onClose={() => setOpen(false)}
          >
            <input aria-label="Kept draft" defaultValue="" />
          </ResponsiveDialogSurface>
        </>
      );
    }
    render(<Sheet />);

    // `hidden: true` also counts what aria-hidden or display:none hides: the
    // closed sheet must not be a dialog at all, not merely a hidden one.
    expect(screen.queryAllByRole('dialog', { hidden: true })).toHaveLength(0);
    const draft = screen.getByLabelText('Kept draft') as HTMLInputElement;
    expect(draft.closest('[inert]')).not.toBeNull();
    fireEvent.change(draft, { target: { value: 'half typed' } });

    fireEvent.click(screen.getByRole('button', { name: 'Open tools' }));
    const dialog = screen.getByRole('dialog', { name: 'Tools' });
    // The same node, so the content's state survived the open.
    expect(dialog.contains(draft)).toBe(true);
    expect(draft.value).toBe('half typed');
    expect(draft.closest('[inert]')).toBeNull();
  });

  test('contains a phone dialog in the visual viewport without focusing its input', async () => {
    const viewport = setMobileViewport(true);
    const initialFocusRef = { current: null as HTMLInputElement | null };

    render(
      <ResponsiveDialogSurface
        layer="dialog"
        ariaLabel="Phone picker"
        initialFocusRef={initialFocusRef}
        initialFocusPolicy="desktop"
        onClose={vi.fn()}
      >
        <input ref={initialFocusRef} aria-label="Search" />
      </ResponsiveDialogSurface>,
    );

    const dialog = screen.getByRole('dialog', { name: 'Phone picker' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(dialog);
    expect(document.activeElement).not.toBe(screen.getByLabelText('Search'));

    viewport.height = 480;
    viewport.offsetTop = 12;
    viewport.dispatchEvent(new Event('resize'));
    await waitFor(() => {
      const overlay = document.querySelector<HTMLElement>(
        '.responsive-surface-overlay',
      )!;
      expect(
        overlay.style.getPropertyValue('--responsive-visual-viewport-height'),
      ).toBe('480px');
      expect(
        overlay.style.getPropertyValue('--responsive-visual-viewport-top'),
      ).toBe('12px');
    });
  });

  test('marks the overlay as a sheet only where it presents as one', () => {
    for (const mobile of [true, false]) {
      setMobileViewport(mobile);
      const { unmount } = render(
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="Presentation"
          onClose={vi.fn()}
        >
          <p>Body</p>
        </ResponsiveDialogSurface>,
      );
      const overlay = document.querySelector('.responsive-surface-overlay');
      expect(overlay?.hasAttribute('data-sheet')).toBe(mobile);
      unmount();
    }
  });

  test('keeps keyboard focus on the chosen action as a dialog becomes a sheet and back', () => {
    const media = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal('matchMedia', () => media);
    render(<HistoryPicker />);
    const dialog = screen.getByRole('dialog', { name: 'History picker' });
    const done = screen.getByRole('button', { name: 'Done' });
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(done);
    for (const matches of [true, false]) {
      act(() => {
        media.matches = matches;
        media.dispatchEvent(Object.assign(new Event('change'), { matches }));
      });
      expect(dialog.closest('[data-sheet]') !== null).toBe(matches);
      expect(document.activeElement).toBe(done);
    }
  });

  test('owns desktop focus, keyboard containment, Escape, and backdrop dismissal', () => {
    setMobileViewport(false);
    const onClose = vi.fn();
    const initialFocusRef = { current: null as HTMLInputElement | null };
    render(
      <ResponsiveDialogSurface
        layer="dialog"
        ariaLabel="Desktop picker"
        initialFocusRef={initialFocusRef}
        initialFocusPolicy="desktop"
        onClose={onClose}
      >
        <input ref={initialFocusRef} aria-label="Search" />
        <button type="button">Done</button>
      </ResponsiveDialogSurface>,
    );

    const search = screen.getByLabelText('Search');
    const done = screen.getByRole('button', { name: 'Done' });
    expect(document.activeElement).toBe(search);

    done.focus();
    expect(fireEvent.keyDown(done, { key: 'Tab' })).toBe(false);
    expect(document.activeElement).toBe(search);
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();

    fireEvent.pointerDown(
      document.querySelector<HTMLElement>('.responsive-surface-overlay')!,
    );
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  test.each([
    { mobile: false, shiftKey: true },
    { mobile: false, shiftKey: false },
    { mobile: true, shiftKey: true },
    { mobile: true, shiftKey: false },
  ])(
    'contains Tab from initial panel focus and wraps boundaries (mobile=$mobile, shift=$shiftKey)',
    ({ mobile, shiftKey }) => {
      setMobileViewport(mobile);
      render(
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="Panel-focused dialog"
          onClose={vi.fn()}
        >
          <h2 tabIndex={-1}>Details</h2>
          <button type="button">First action</button>
          <button type="button">Last action</button>
        </ResponsiveDialogSurface>,
      );

      const dialog = screen.getByRole('dialog', {
        name: 'Panel-focused dialog',
      });
      const first = screen.getByRole('button', { name: 'First action' });
      const last = screen.getByRole('button', { name: 'Last action' });
      expect(document.activeElement).toBe(dialog);
      expect(fireEvent.keyDown(dialog, { key: 'Tab', shiftKey })).toBe(false);
      expect(document.activeElement).toBe(shiftKey ? last : first);

      const heading = screen.getByRole('heading', { name: 'Details' });
      heading.focus();
      expect(fireEvent.keyDown(heading, { key: 'Tab', shiftKey })).toBe(true);
      expect(document.activeElement).toBe(heading);

      (shiftKey ? first : last).focus();
      fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey });
      expect(document.activeElement).toBe(shiftKey ? last : first);
    },
  );

  test.each([true, false])(
    'leaves portaled intermediate Tab to its owner (nested surface=%s)',
    (nested) => {
      setMobileViewport(false);
      const inputs = (
        <>
          <input aria-label="Inner first" />
          <input aria-label="Inner second" />
          <input aria-label="Inner third" />
        </>
      );
      render(
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="Outer"
          onClose={vi.fn()}
        >
          <button type="button">Outer first</button>
          {nested ? (
            <ResponsiveDialogSurface
              layer="dialog"
              ariaLabel="Inner"
              onClose={vi.fn()}
            >
              {inputs}
            </ResponsiveDialogSurface>
          ) : (
            createPortal(inputs, document.body)
          )}
          <button type="button">Outer last</button>
        </ResponsiveDialogSurface>,
      );
      const first = screen.getByRole('textbox', { name: 'Inner first' });
      first.focus();
      expect(fireEvent.keyDown(first, { key: 'Tab' })).toBe(true);
      expect(document.activeElement).toBe(first);
    },
  );

  test('still dismisses on Escape from a portaled child that leaves it unhandled', () => {
    setMobileViewport(false);
    const onClose = vi.fn();
    render(
      <ResponsiveDialogSurface
        layer="dialog"
        ariaLabel="Outer"
        onClose={onClose}
      >
        <button type="button">Outer first</button>
        {createPortal(<input aria-label="Portaled field" />, document.body)}
      </ResponsiveDialogSurface>,
    );
    const field = screen.getByRole('textbox', { name: 'Portaled field' });
    field.focus();
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  test.each(['summary', 'contenteditable', 'shadow input'])(
    'leaves native Tab alone from an internal %s',
    (kind) => {
      setMobileViewport(false);
      render(
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="Native focus"
          onClose={vi.fn()}
        >
          <button type="button">First</button>
          <details open>
            <summary>Advanced</summary>
          </details>
          <div contentEditable data-testid="editable" />
          <div data-testid="shadow-host" />
          <button type="button">Last</button>
        </ResponsiveDialogSurface>,
      );
      let target =
        kind === 'summary'
          ? screen.getByText('Advanced')
          : screen.getByTestId('editable');
      if (kind === 'shadow input') {
        const shadow = screen
          .getByTestId('shadow-host')
          .attachShadow({ mode: 'open' });
        target = document.createElement('input');
        shadow.append(target);
      }
      target.focus();
      expect(fireEvent.keyDown(target, { key: 'Tab', composed: true })).toBe(
        true,
      );
      expect(document.activeElement).toBe(
        kind === 'shadow input' ? screen.getByTestId('shadow-host') : target,
      );
    },
  );

  test('renders an alert dialog with the same modal keyboard and close contract', () => {
    setMobileViewport(false);
    const onClose = vi.fn();
    render(
      <ResponsiveDialogSurface
        layer="dialog"
        ariaLabel="Destructive confirmation"
        role="alertdialog"
        onClose={onClose}
      >
        <button type="button">Cancel</button>
        <button type="button">Delete</button>
      </ResponsiveDialogSurface>,
    );

    const alertDialog = screen.getByRole('alertdialog', {
      name: 'Destructive confirmation',
    });
    expect(alertDialog.getAttribute('aria-modal')).toBe('true');
    expect(screen.queryByRole('dialog')).toBeNull();

    const cancel = screen.getByRole('button', { name: 'Cancel' });
    const remove = screen.getByRole('button', { name: 'Delete' });
    remove.focus();
    expect(fireEvent.keyDown(remove, { key: 'Tab' })).toBe(false);
    expect(document.activeElement).toBe(cancel);

    fireEvent.keyDown(cancel, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  test.each(['draft', 'file dialog'])(
    'the picker returns to its button after closing from the %s in the same frame',
    async (first) => {
      setMobileViewport(true);
      render(<PickerComposer />);
      const draft = screen.getByLabelText('Message');
      const trigger = screen.getByRole('button', { name: 'Agent & model' });
      const files = screen.getByRole('button', { name: 'Files' });
      const fromDraft = first === 'draft';
      (fromDraft ? draft : files).focus();
      fireEvent.click(fromDraft ? trigger : files);
      const firstPanel = screen.getByRole('dialog');
      const focused = fromDraft ? draft : firstPanel;
      expect(document.activeElement).toBe(focused);
      fireEvent.keyDown(focused, { key: 'Escape' });
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement).toBe(fromDraft ? draft : document.body);

      // Reopen from the button before the first return can run.
      trigger.focus();
      fireEvent.click(trigger);
      const panel = screen.getByRole('dialog', { name: 'Picker' });
      expect(document.activeElement).toBe(panel);
      fireEvent.keyDown(panel, { key: 'Escape' });
      expect(screen.queryByRole('dialog')).toBeNull();
      await nextFocusFrame();
      expect(document.activeElement).toBe(trigger);
    },
  );

  test('a replacement dialog without its own opener returns to the first button', async () => {
    setMobileViewport(true);
    render(<button type="button">Start</button>);
    const start = screen.getByRole('button', { name: 'Start' });
    start.focus();
    const step = (name: string) => (
      <ResponsiveDialogSurface
        key={name}
        layer="dialog"
        ariaLabel={name}
        onClose={() => {}}
        initialFocusPolicy="desktop"
      >
        <button type="button">Continue</button>
      </ResponsiveDialogSurface>
    );
    const dialog = render(step('First'));
    screen.getByRole('button', { name: 'Continue' }).focus();
    dialog.rerender(step('Second'));
    const second = screen.getByRole('dialog', { name: 'Second' });
    expect(document.activeElement).toBe(second);
    await nextFocusFrame();
    expect(document.activeElement).toBe(second);
    dialog.unmount();
    await nextFocusFrame();
    expect(document.activeElement).toBe(start);
  });

  test('a phone picker keeps the draft focused while the previous dialog closes', async () => {
    setMobileViewport(true);
    render(<PickerComposer />);
    const files = screen.getByRole('button', { name: 'Files' });
    files.focus();
    fireEvent.click(files);
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Files' }), {
      key: 'Escape',
    });
    const draft = screen.getByLabelText('Message');
    draft.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Agent & model' }));
    expect(screen.getByRole('dialog', { name: 'Picker' })).toBeTruthy();
    await nextFocusFrame();
    expect(document.activeElement).toBe(draft);
    fireEvent.keyDown(draft, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(draft);
  });

  test('nested dialogs closing in the same frame return to the original button', async () => {
    setMobileViewport(false);
    render(
      <main>
        <button type="button">Start</button>
      </main>,
    );
    const start = screen.getByRole('button', { name: 'Start' });
    start.focus();
    const outer = render(
      <ResponsiveDialogSurface
        layer="dialog"
        ariaLabel="Outer"
        onClose={() => {}}
      >
        <button type="button">Next</button>
      </ResponsiveDialogSurface>,
    );
    screen.getByRole('button', { name: 'Next' }).focus();
    const inner = render(
      <ResponsiveDialogSurface
        layer="dialog"
        ariaLabel="Inner"
        onClose={() => {}}
      >
        Finish
      </ResponsiveDialogSurface>,
    );
    expect(document.activeElement).toBe(
      screen.getByRole('dialog', { name: 'Inner' }),
    );
    inner.unmount();
    outer.unmount();
    await nextFocusFrame();
    expect(document.activeElement).toBe(start);
  });

  test('StrictMode keeps focus inside a mounted dialog and returns it only after closing', async () => {
    setMobileViewport(true);
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open details
          </button>
          {open && (
            <ResponsiveDialogSurface
              layer="dialog"
              ariaLabel="Details"
              onClose={() => setOpen(false)}
            >
              <button type="button">Action</button>
            </ResponsiveDialogSurface>
          )}
        </>
      );
    }
    render(
      <StrictMode>
        <Harness />
      </StrictMode>,
    );
    const trigger = screen.getByRole('button', { name: 'Open details' });
    trigger.focus();
    fireEvent.click(trigger);
    await act(async () => {
      await new Promise(requestAnimationFrame);
    });
    expect(document.activeElement).toBe(
      screen.getByRole('dialog', { name: 'Details' }),
    );
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Details' })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  test('a caller that turns the focus return off while the dialog is open keeps focus inside it', async () => {
    setMobileViewport(false);
    const surface = (returns: boolean) => (
      <>
        <button type="button">Opener</button>
        {/* As a form that has just succeeded, on its way to a new page. */}
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="New item"
          restoreFocusOnClose={returns}
          onClose={() => {}}
        >
          <input aria-label="Name" />
        </ResponsiveDialogSurface>
      </>
    );
    const { rerender } = render(<button type="button">Opener</button>);
    screen.getByRole('button', { name: 'Opener' }).focus();
    rerender(surface(true));
    const name = screen.getByLabelText('Name');
    name.focus();
    rerender(surface(false));
    await act(async () => {
      await new Promise(requestAnimationFrame);
    });
    expect(document.activeElement).toBe(name);
  });

  test.each([
    { restoreFocusOnClose: undefined, destination: 'trigger' },
    { restoreFocusOnClose: false, destination: 'caller' },
  ])(
    'leaves focus to the $destination after the dialog unmounts',
    async ({ restoreFocusOnClose, destination }) => {
      setMobileViewport(false);

      function Harness() {
        const [open, setOpen] = useState(false);
        const inputRef = useRef<HTMLInputElement>(null);
        return (
          <>
            <button type="button" onClick={() => setOpen(true)}>
              Open
            </button>
            {open && (
              <ResponsiveDialogSurface
                layer="dialog"
                ariaLabel="Restoring picker"
                initialFocusRef={inputRef}
                initialFocusPolicy="desktop"
                restoreFocusOnClose={restoreFocusOnClose}
                onClose={() => setOpen(false)}
              >
                <input ref={inputRef} aria-label="Search" />
              </ResponsiveDialogSurface>
            )}
          </>
        );
      }

      render(<Harness />);
      const trigger = screen.getByRole('button', { name: 'Open' });
      trigger.focus();
      fireEvent.click(trigger);
      const search = screen.getByLabelText('Search');
      expect(document.activeElement).toBe(search);
      fireEvent.keyDown(search, { key: 'Escape' });
      await act(async () => {
        await new Promise(requestAnimationFrame);
      });
      expect(document.activeElement).toBe(
        destination === 'trigger' ? trigger : document.body,
      );
    },
  );

  /**
   * archive#1126. The shape of every delete confirm in the app: the button that
   * opened the dialog lives on the row the confirm removes, so by the time the
   * dialog restores focus its return target is detached. The `isConnected`
   * guard correctly declines to focus a detached node, and before this fix
   * nothing else was focused — `document.activeElement` fell back to `<body>`
   * and the next Tab restarted from the top of the document.
   *
   * The chain has to be captured while the trigger is still attached: React
   * removes the row on its own, which nulls the trigger's `parentElement`, so
   * there is nothing left to walk at unmount time.
   */
  function DeleteRowHarness({
    triggerLabel = 'Delete row-2',
  }: {
    triggerLabel?: string;
  }) {
    const [rows, setRows] = useState(['row-1', 'row-2', 'row-3']);
    const [confirming, setConfirming] = useState<string | null>(null);
    return (
      <main>
        <h1>Connections</h1>
        <div data-testid="row-list">
          {rows.map((row) => (
            <div key={row} data-testid={`row-${row}`}>
              <span>{row}</span>
              <button type="button" onClick={() => setConfirming(row)}>
                Delete {row}
              </button>
            </div>
          ))}
        </div>
        {confirming && (
          <ResponsiveDialogSurface
            layer="dialog"
            ariaLabel="Confirm delete"
            initialFocusPolicy="always"
            onClose={() => setConfirming(null)}
          >
            <button
              type="button"
              onClick={() => {
                setRows((current) => current.filter((r) => r !== confirming));
                setConfirming(null);
              }}
            >
              Confirm
            </button>
          </ResponsiveDialogSurface>
        )}
        <p>{triggerLabel}</p>
      </main>
    );
  }

  test('falls back to the nearest surviving ancestor when the trigger is deleted', async () => {
    setMobileViewport(false);
    render(<DeleteRowHarness />);

    const trigger = screen.getByRole('button', { name: 'Delete row-2' });
    const list = screen.getByTestId('row-list');
    trigger.focus();
    fireEvent.click(trigger);

    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(screen.queryByTestId('row-row-2')).toBeNull();

    await waitFor(() => expect(document.activeElement).toBe(list));
    expect(document.activeElement).not.toBe(document.body);
    // The container is made programmatically focusable, never tabbable: adding
    // it to the tab order would put a stop on every list in the app.
    expect(list.getAttribute('tabindex')).toBe('-1');
  });

  test('still restores the trigger itself when it survives the dialog', async () => {
    setMobileViewport(false);
    render(<DeleteRowHarness />);

    const trigger = screen.getByRole('button', { name: 'Delete row-2' });
    const list = screen.getByTestId('row-list');
    trigger.focus();
    fireEvent.click(trigger);

    fireEvent.keyDown(
      document.querySelector<HTMLElement>('.responsive-surface-panel')!,
      { key: 'Escape' },
    );

    await waitFor(() => expect(document.activeElement).toBe(trigger));
    // The surviving trigger is the first link in the chain, so no ancestor is
    // touched at all.
    expect(list.hasAttribute('tabindex')).toBe(false);
  });

  /**
   * The whole ancestry can go — a confirm that swaps the route, or a list whose
   * own container is replaced. `<body>` is then the only surviving "ancestor",
   * and focusing it is the very thing #1126 is about, so the walk stops short of
   * it: the outcome is the pre-fix one (nothing focused) rather than a worse one
   * (`<body>` focused *and* carrying a `tabindex` this component wrote onto a
   * node it does not own). Without this case the body stop is unfalsifiable —
   * every other harness has a surviving ancestor that is found first.
   */
  test('never focuses or marks document.body when nothing in the chain survives', async () => {
    setMobileViewport(false);

    function ReplaceEverythingHarness() {
      const [replaced, setReplaced] = useState(false);
      const [confirming, setConfirming] = useState(false);
      if (replaced) return <section data-testid="after">Gone</section>;
      return (
        <section data-testid="before">
          <button type="button" onClick={() => setConfirming(true)}>
            Delete everything
          </button>
          {confirming && (
            <ResponsiveDialogSurface
              layer="dialog"
              ariaLabel="Confirm delete"
              initialFocusPolicy="always"
              onClose={() => setConfirming(false)}
            >
              <button
                type="button"
                onClick={() => {
                  setConfirming(false);
                  setReplaced(true);
                }}
              >
                Confirm
              </button>
            </ResponsiveDialogSurface>
          )}
        </section>
      );
    }

    render(<ReplaceEverythingHarness />);
    const trigger = screen.getByRole('button', { name: 'Delete everything' });
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(screen.queryByTestId('before')).toBeNull();

    // Give the restoration rAF the same room the other cases get.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(document.body.hasAttribute('tabindex')).toBe(false);
    expect(document.documentElement.hasAttribute('tabindex')).toBe(false);
  });

  /**
   * archive#1206 gap 1. The fallback made the rAF fire on essentially every
   * close (some ancestor almost always survives), so it started winning races
   * it used to lose: before #1187 the detached trigger meant nothing happened
   * and whoever else moved focus in that frame kept it. A confirm that deletes
   * its own row *and* opens a follow-up dialog is the probed shape — the
   * fallback landed on the container behind the new dialog, which is worse than
   * `<body>`: the panel's Tab containment is an `onKeyDown` on the panel, so
   * with focus outside it the modal is no longer a trap, and nothing says so.
   */
  test('never pulls focus out of a dialog that is still open', async () => {
    setMobileViewport(false);

    function FollowUpHarness() {
      const [rows, setRows] = useState(['row-1', 'row-2']);
      const [confirming, setConfirming] = useState<string | null>(null);
      const [renaming, setRenaming] = useState(false);
      const renameRef = useRef<HTMLInputElement>(null);
      return (
        <main>
          <div data-testid="row-list">
            {rows.map((row) => (
              <div key={row} data-testid={`row-${row}`}>
                <button type="button" onClick={() => setConfirming(row)}>
                  Delete {row}
                </button>
              </div>
            ))}
          </div>
          {confirming && (
            <ResponsiveDialogSurface
              layer="dialog"
              ariaLabel="Confirm delete"
              initialFocusPolicy="always"
              onClose={() => setConfirming(null)}
            >
              <button
                type="button"
                onClick={() => {
                  setRows((current) => current.filter((r) => r !== confirming));
                  setConfirming(null);
                  setRenaming(true);
                }}
              >
                Confirm
              </button>
            </ResponsiveDialogSurface>
          )}
          {renaming && (
            <ResponsiveDialogSurface
              layer="dialog"
              ariaLabel="Rename what is left"
              initialFocusPolicy="always"
              initialFocusRef={renameRef}
              onClose={() => setRenaming(false)}
            >
              <input ref={renameRef} aria-label="New name" />
            </ResponsiveDialogSurface>
          )}
        </main>
      );
    }

    render(<FollowUpHarness />);
    const trigger = screen.getByRole('button', { name: 'Delete row-2' });
    const list = screen.getByTestId('row-list');
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(screen.queryByTestId('row-row-2')).toBeNull();

    const renameField = screen.getByLabelText('New name');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(document.activeElement).toBe(renameField);
    // Nor may the container behind the open dialog be marked focusable: the
    // stray attribute is the visible tell that the walk ran at all.
    expect(list.hasAttribute('tabindex')).toBe(false);

    // Leave the shared dialog-history stack as this test found it — a dialog
    // still open at teardown orphans its marker, and the next test's
    // `history.back` then lands on that marker instead of its own entry.
    fireEvent.keyDown(renameField, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByLabelText('New name')).toBeNull());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  });

  test('keeps a system blocker non-dismissible and its actions on the shared row contract', () => {
    setMobileViewport(true);
    const onClose = vi.fn();
    render(
      <ResponsiveDialogSurface
        ariaLabel="Installing plugin"
        dismissible={false}
        layer="system"
        onClose={onClose}
      >
        <p>Installing…</p>
        <ResponsiveSurfaceActions className="feature-actions">
          <button type="button">Background</button>
        </ResponsiveSurfaceActions>
      </ResponsiveDialogSurface>,
    );

    const overlay = document.querySelector<HTMLElement>(
      '.responsive-surface-overlay',
    )!;
    expect(overlay.dataset.responsiveLayer).toBe('system');
    expect(
      document
        .querySelector('.feature-actions')
        ?.classList.contains('responsive-surface-actions'),
    ).toBe(true);

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    fireEvent.pointerDown(overlay);
    expect(onClose).not.toHaveBeenCalled();
  });

  test('browser Back dismisses the dialog without navigating its page', async () => {
    setMobileViewport(true);

    function Harness() {
      const [open, setOpen] = useState(true);
      return open ? (
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="History picker"
          onClose={() => setOpen(false)}
        >
          <p>Dialog content</p>
        </ResponsiveDialogSurface>
      ) : (
        <p>Closed</p>
      );
    }

    render(<Harness />);
    expect(screen.getByRole('dialog', { name: 'History picker' })).toBeTruthy();

    window.history.back();

    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'History picker' }),
      ).toBeNull(),
    );
    expect(window.location.pathname).toBe('/dialog-test');
  });

  test('stacked dialogs dismiss one history layer at a time', async () => {
    setMobileViewport(false);

    function Harness() {
      const [outerOpen, setOuterOpen] = useState(true);
      const [innerOpen, setInnerOpen] = useState(false);
      if (!outerOpen) return <p>All closed</p>;
      return (
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="Outer dialog"
          onClose={() => setOuterOpen(false)}
        >
          <button type="button" onClick={() => setInnerOpen(true)}>
            Open inner
          </button>
          {innerOpen && (
            <ResponsiveDialogSurface
              layer="dialog"
              ariaLabel="Inner dialog"
              onClose={() => setInnerOpen(false)}
            >
              <p>Inner content</p>
            </ResponsiveDialogSurface>
          )}
        </ResponsiveDialogSurface>
      );
    }

    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Open inner' }));
    expect(screen.getByRole('dialog', { name: 'Inner dialog' })).toBeTruthy();

    window.history.back();
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Inner dialog' })).toBeNull(),
    );
    expect(screen.getByRole('dialog', { name: 'Outer dialog' })).toBeTruthy();

    window.history.back();
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Outer dialog' })).toBeNull(),
    );
  });

  // #5876: the browser makes an entry for a fragment change and fires the
  // event Back fires. The layer stays; its own Back and close still work.
  test('a fragment change keeps the dialog, Back from it returns to the dialog, and the next Back closes it', async () => {
    setMobileViewport(true);

    function Harness() {
      const [open, setOpen] = useState(true);
      return open ? (
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="History picker"
          onClose={() => setOpen(false)}
        >
          <p>Dialog content</p>
        </ResponsiveDialogSurface>
      ) : (
        <p>Closed</p>
      );
    }

    render(<Harness />);
    act(() => {
      window.location.hash = 'section';
    });
    await flushHistoryTraversals();
    expect(window.location.hash).toBe('#section');
    expect(screen.getByRole('dialog', { name: 'History picker' })).toBeTruthy();

    // Back undoes the fragment change and lands on the dialog's own entry.
    act(() => window.history.back());
    await flushHistoryTraversals();
    expect(window.location.hash).toBe('');
    expect(screen.getByRole('dialog', { name: 'History picker' })).toBeTruthy();

    act(() => window.history.back());
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'History picker' }),
      ).toBeNull(),
    );
    expect(window.location.pathname).toBe('/dialog-test');
  });

  // The entry beneath a dialog can itself be a fragment entry with no state:
  // Back onto it is still Back, at the address the dialog was opened on.
  //
  // This guards the fix; it does not prove it. It passes on `main` too, where
  // every entry off the layer is read as Back. It fails when the stamp on the
  // entry beneath is removed while the fragment rule stays (the identity
  // reverted), because a state-less entry beneath would then be taken for a
  // fragment entry and Back would not close the dialog. The fragment cases
  // above and the Chromium file prove the fix itself.
  test('Back onto a fragment entry the dialog was opened over still closes it', async () => {
    setMobileViewport(true);
    window.location.hash = 'opened-here';
    await flushHistoryTraversals();
    expect(window.history.state ?? null).toBeNull();

    function Harness() {
      const [open, setOpen] = useState(true);
      return open ? (
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="History picker"
          onClose={() => setOpen(false)}
        >
          <p>Dialog content</p>
        </ResponsiveDialogSurface>
      ) : (
        <p>Closed</p>
      );
    }

    render(<Harness />);
    expect(screen.getByRole('dialog', { name: 'History picker' })).toBeTruthy();
    act(() => window.history.back());
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'History picker' }),
      ).toBeNull(),
    );
    expect(window.location.hash).toBe('#opened-here');
  });

  // #5876, found again in review: the entry the browser makes for a fragment
  // change is told apart from the entry beneath the dialog by what each carries,
  // not by its address. Set back to the address the dialog was opened on, the
  // new entry is still a new entry.
  test('a fragment changed and then set back to the address the dialog opened on keeps the dialog, through Back and Forward', async () => {
    setMobileViewport(true);
    window.location.hash = 'original';
    await flushHistoryTraversals();

    function Harness() {
      const [open, setOpen] = useState(true);
      return open ? (
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="History picker"
          onClose={() => setOpen(false)}
        >
          <p>Dialog content</p>
        </ResponsiveDialogSurface>
      ) : (
        <p>Closed</p>
      );
    }

    render(<Harness />);
    const dialog = () =>
      screen.queryByRole('dialog', { name: 'History picker' });
    expect(dialog()).toBeTruthy();

    act(() => {
      window.location.hash = 'other';
    });
    await flushHistoryTraversals();
    expect(window.location.hash).toBe('#other');
    expect(dialog()).toBeTruthy();

    // Not Back: a new entry that happens to carry the remembered address.
    act(() => {
      window.location.hash = 'original';
    });
    await flushHistoryTraversals();
    expect(window.location.hash).toBe('#original');
    expect(dialog()).toBeTruthy();

    act(() => window.history.back());
    await flushHistoryTraversals();
    expect(window.location.hash).toBe('#other');
    expect(dialog()).toBeTruthy();

    act(() => window.history.forward());
    await flushHistoryTraversals();
    expect(window.location.hash).toBe('#original');
    expect(dialog()).toBeTruthy();

    // Back to the dialog's own entry, then off it: only that one closes it.
    act(() => window.history.back());
    await flushHistoryTraversals();
    act(() => window.history.back());
    await flushHistoryTraversals();
    expect(dialog()).toBeTruthy();
    act(() => window.history.back());
    await waitFor(() => expect(dialog()).toBeNull());
    expect(window.location.hash).toBe('#original');
  });

  // #5876, round 2: the app rewrites the query of the live entry in place (the
  // navigation store spreads the state it finds and adds its index). A fragment
  // entry that has been given state that way is still a fragment entry.
  test('a fragment entry whose query was rewritten still keeps the dialog on Back and Forward', async () => {
    setMobileViewport(true);
    function Harness() {
      const [open, setOpen] = useState(true);
      return open ? (
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="History picker"
          onClose={() => setOpen(false)}
        >
          <p>Dialog content</p>
        </ResponsiveDialogSurface>
      ) : (
        <p>Closed</p>
      );
    }
    render(<Harness />);
    const dialog = () =>
      screen.queryByRole('dialog', { name: 'History picker' });
    act(() => {
      window.location.hash = 'section';
    });
    await flushHistoryTraversals();
    expect(dialog()).toBeTruthy();
    act(() => {
      window.history.replaceState(
        { ...(window.history.state ?? {}), __stationNavigationIndex: 7 },
        '',
        `${window.location.pathname}?dock=1${window.location.hash}`,
      );
    });
    expect(window.location.search).toBe('?dock=1');
    // Back to the dialog's own entry, then Forward onto the rewritten entry.
    act(() => window.history.back());
    await flushHistoryTraversals();
    expect(dialog()).toBeTruthy();
    act(() => window.history.forward());
    await flushHistoryTraversals();
    expect(window.location.hash).toBe('#section');
    expect(dialog()).toBeTruthy();
    // Back, then Back again: only the second leaves the dialog's own entry.
    act(() => window.history.back());
    await flushHistoryTraversals();
    act(() => window.history.back());
    await waitFor(() => expect(dialog()).toBeNull());
  });

  // #5876, round 3: a layer that is closed out of view and opened again under
  // the same id (the draft when the dock is collapsed and shown again) is a new
  // registration. The fragment entry the earlier one stamped, which the new
  // layer now sits over, is the entry a Back off the layer lands on: it closes
  // the layer.
  test('a layer opened again under the same id over a fragment entry its earlier registration stamped closes on Back', async () => {
    const closed = vi.fn();
    const host = { removed: false };
    const release = registerDialogHistory('draft-layer', closed, host);
    act(() => {
      window.location.hash = 'section';
    });
    await flushHistoryTraversals();
    // The dock collapses with the draft still mounted: released out of view.
    host.removed = true;
    release();
    await flushHistoryTraversals();
    // Shown again, on that fragment.
    host.removed = false;
    const releaseAgain = registerDialogHistory('draft-layer', closed, host);
    await flushHistoryTraversals();
    expect(closed).not.toHaveBeenCalled();
    act(() => window.history.back());
    await flushHistoryTraversals();
    expect(closed).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledWith('back');
    releaseAgain();
    await flushHistoryTraversals();
  });

  test('a route change while the dialog is open still closes it after a fragment change', async () => {
    setMobileViewport(true);
    function Harness() {
      const [open, setOpen] = useState(true);
      return open ? (
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="History picker"
          onClose={() => setOpen(false)}
        >
          <p>Dialog content</p>
        </ResponsiveDialogSurface>
      ) : (
        <p>Closed</p>
      );
    }
    render(<Harness />);
    act(() => {
      window.location.hash = 'section';
    });
    await flushHistoryTraversals();
    expect(screen.getByRole('dialog', { name: 'History picker' })).toBeTruthy();
    // The app moves to another route and says so, as its navigation store does.
    act(() => {
      window.history.pushState({ page: 'elsewhere' }, '', '/dialog-elsewhere');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'History picker' }),
      ).toBeNull(),
    );
    expect(window.location.pathname).toBe('/dialog-elsewhere');
  });

  // #5965. Where the browser reports where entries sit, a traversal that lands
  // below the layer's own entry has left the layer, whatever that entry looks
  // like. Without positions an older fragment entry reads as a fragment change.
  test.each([true, false])(
    'a jump over the dialog to an older fragment (positions reported: %s)',
    async (reportPositions) => {
      setMobileViewport(true);
      const positions = reportPositions ? reportHistoryPositions() : undefined;
      try {
        act(() => {
          window.location.hash = 'old';
        });
        await flushHistoryTraversals();
        act(() => {
          window.location.hash = 'current';
        });
        await flushHistoryTraversals();
        render(<HistoryPicker />);
        act(() => window.history.go(-2));
        await flushHistoryTraversals();
        expect(window.location.hash).toBe('#old');
        const dialog = screen.queryByRole('dialog', { name: 'History picker' });
        if (reportPositions) {
          expect(dialog).toBeNull();
          // Not taken for a fragment entry of the layer's: it gets no stamp.
          expect(window.history.state ?? null).toBeNull();
        } else {
          expect(dialog).toBeTruthy();
        }
      } finally {
        positions?.stop();
      }
    },
  );

  test('a jump behind two stacked layers closes both, the top one first', async () => {
    const positions = reportHistoryPositions();
    const closed: string[] = [];
    window.history.pushState({ page: 'inventory' }, '', '/dialog-inventory');
    const outer = registerDialogHistory('jump-outer', () =>
      closed.push('outer'),
    );
    const inner = registerDialogHistory('jump-inner', () =>
      closed.push('inner'),
    );
    try {
      act(() => window.history.go(-3));
      await flushHistoryTraversals();
      expect(window.location.pathname).toBe('/dialog-test');
      expect(closed).toEqual(['inner', 'outer']);
    } finally {
      outer();
      inner();
      await flushHistoryTraversals();
      positions.stop();
    }
  });

  // A transcript link's entry carries the phone reader's marker as well, and a
  // reload re-attaches the reader on it. Back onto the reader's first entry is
  // still inside the reader; the Back after it leaves.
  test('a layer re-attached on its second marked entry stays open on Back to its first', async () => {
    const positions = reportHistoryPositions();
    const closed = vi.fn();
    const marker = { __stationDialog: 'reader-two-entries' };
    window.history.pushState(marker, '', '/dialog-test?chat=first');
    window.history.pushState(marker, '', '/dialog-test?chat=linked');
    const release = registerDialogHistory('reader-two-entries', closed, null, {
      adoptLiveEntry: true,
    });
    try {
      act(() => window.history.back());
      await flushHistoryTraversals();
      expect(window.location.search).toBe('?chat=first');
      expect(closed).not.toHaveBeenCalled();
      act(() => window.history.back());
      await flushHistoryTraversals();
      expect(window.location.search).toBe('');
      expect(closed).toHaveBeenCalledExactlyOnceWith('back');
    } finally {
      release();
      await flushHistoryTraversals();
      positions.stop();
    }
  });

  // A browser at its entry limit drops its oldest entry on a push, and every
  // position falls by one. The layer's own entry is followed by its key, so a
  // Back between two fragment entries above it is still above it.
  test('fragment entries made at the browser entry limit keep the dialog on Back', async () => {
    setMobileViewport(true);
    const positions = reportHistoryPositions();
    try {
      window.history.pushState({ page: 'inventory' }, '', '/dialog-inventory');
      render(<HistoryPicker />);
      for (const fragment of ['first', 'second']) {
        act(() => {
          window.location.hash = fragment;
        });
        await flushHistoryTraversals();
        positions.dropOldest();
      }
      act(() => window.history.back());
      await flushHistoryTraversals();
      expect(window.location.hash).toBe('#first');
      expect(
        screen.getByRole('dialog', { name: 'History picker' }),
      ).toBeTruthy();
    } finally {
      positions.stop();
    }
  });

  test('Forward over a Back-dismissed layer at the end always returns to the page beneath', async () => {
    setMobileViewport(true);
    const positions = reportHistoryPositions();
    const beneath = positions.position();
    const traversals = recordPopStates();
    try {
      render(<HistoryPicker />);
      act(() => window.history.back());
      await flushHistoryTraversals();
      expect(
        screen.queryByRole('dialog', { name: 'History picker' }),
      ).toBeNull();
      // Each Forward lands on the closed entry and is sent back: two landings.
      for (const landings of [3, 5]) {
        act(() => window.history.forward());
        await flushHistoryTraversals();
        expect(traversals.landed).toHaveLength(landings);
        expect(positions.position()).toBe(beneath);
      }
    } finally {
      traversals.stop();
      positions.stop();
    }
  });

  test('Back then Forward skips a closed layer in both directions', async () => {
    setMobileViewport(true);
    const positions = reportHistoryPositions();
    window.history.pushState({ page: 'inventory' }, '', '/dialog-inventory');
    const beneath = positions.position();
    const traversals = recordPopStates();
    try {
      render(<HistoryPicker />);
      act(() => {
        window.location.hash = 'section';
      });
      await flushHistoryTraversals();
      const fragment = positions.position();
      expect(fragment).toBe(beneath + 2);
      fireEvent.click(screen.getByRole('button', { name: 'Done' }));
      await flushHistoryTraversals();
      expect(traversals.landed).toHaveLength(1);

      // Back lands on the closed layer's entry and is carried on beneath it.
      act(() => window.history.back());
      await flushHistoryTraversals();
      expect(traversals.landed).toHaveLength(3);
      expect(positions.position()).toBe(beneath);
      expect(window.location.hash).toBe('');
      // The entry says it is closed, and no longer says whose it was: a layer
      // opened later under the same id cannot take it for its own.
      expect(traversals.states[1]).toMatchObject({
        __stationDialogClosed: true,
      });
      expect(traversals.states[1]).not.toHaveProperty('__stationDialog');

      // Forward lands on it again and is carried on to the fragment entry.
      act(() => window.history.forward());
      await flushHistoryTraversals();
      expect(traversals.landed).toHaveLength(5);
      expect(positions.position()).toBe(fragment);
      expect(window.location.hash).toBe('#section');
    } finally {
      traversals.stop();
      positions.stop();
    }
  });

  // Without positions the direction of a traversal is not known, and an entry
  // that sent every visit back could never be passed going forward. It is
  // skipped back once and is an ordinary entry afterwards.
  test('without entry positions, Forward passes a closed layer entry after stopping on it once', async () => {
    setMobileViewport(true);
    vi.stubGlobal('navigation', undefined);
    window.history.pushState({ page: 'inventory' }, '', '/dialog-inventory');
    const traversals = recordPopStates();
    try {
      render(<HistoryPicker />);
      act(() => {
        window.location.hash = 'section';
      });
      await flushHistoryTraversals();
      fireEvent.click(screen.getByRole('button', { name: 'Done' }));
      await flushHistoryTraversals();

      act(() => window.history.back());
      await flushHistoryTraversals();
      expect(traversals.landed).toHaveLength(3);
      expect(window.location.hash).toBe('');
      expect(traversals.states[1]).not.toHaveProperty('__stationDialogClosed');

      act(() => window.history.forward());
      await flushHistoryTraversals();
      expect(traversals.landed).toHaveLength(4);
      expect(window.location.hash).toBe('');
      act(() => window.history.forward());
      await flushHistoryTraversals();
      expect(traversals.landed).toHaveLength(5);
      expect(window.location.hash).toBe('#section');
    } finally {
      traversals.stop();
    }
  });

  test('a replacement publishes after cleanup Back skips two orphaned layers', async () => {
    const closed = vi.fn();
    const older = registerDialogHistory('older-layer', vi.fn());
    const middle = registerDialogHistory('middle-layer', vi.fn());
    const top = registerDialogHistory('top-layer', vi.fn());
    older();
    middle();
    top();
    await Promise.resolve();
    const replacement = registerDialogHistory('replacement-layer', closed);
    try {
      await waitFor(() =>
        expect(window.history.state?.__stationDialog).toBe('replacement-layer'),
      );
      act(() => window.history.back());
      await flushHistoryTraversals();
      expect(closed).toHaveBeenCalledExactlyOnceWith('back');
      expect(entryState(window.history.state)).toBeNull();
    } finally {
      replacement();
    }
  });

  // Closing by its own control after a fragment change leaves the dialog's
  // entry behind as one Back skips, so Back does not stop on a dead layer.
  test('a dialog closed after a fragment change leaves an entry Back skips', async () => {
    setMobileViewport(true);
    window.history.pushState({ page: 'inventory' }, '', '/dialog-inventory');

    render(<HistoryPicker />);
    act(() => {
      window.location.hash = 'section';
    });
    await flushHistoryTraversals();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await flushHistoryTraversals();
    expect(window.location.hash).toBe('#section');

    // One Back: over the fragment entry's predecessor (the closed dialog's
    // layer, skipped) to the page the dialog was opened on.
    act(() => window.history.back());
    await flushHistoryTraversals();
    expect(window.location.pathname).toBe('/dialog-inventory');
    expect(window.location.hash).toBe('');
    act(() => window.history.back());
    await flushHistoryTraversals();
    expect(window.location.pathname).toBe('/dialog-test');
  });

  test('ordinary close removes its history layer', async () => {
    setMobileViewport(false);

    function Harness() {
      const [open, setOpen] = useState(true);
      return open ? (
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="Close picker"
          onClose={() => setOpen(false)}
        >
          <button type="button" onClick={() => setOpen(false)}>
            Close now
          </button>
        </ResponsiveDialogSurface>
      ) : null;
    }

    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Close now' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() =>
      expect(window.history.state.__stationDialog).toBeUndefined(),
    );
    expect(window.location.pathname).toBe('/dialog-test');
  });

  test('ordinary close on an unchanged URL folds its layer by travelling back', async () => {
    setMobileViewport(false);
    const back = vi.spyOn(window.history, 'back');

    function Harness() {
      const [open, setOpen] = useState(true);
      return open ? (
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="Steady picker"
          onClose={() => setOpen(false)}
        >
          <button type="button" onClick={() => setOpen(false)}>
            Close now
          </button>
        </ResponsiveDialogSurface>
      ) : null;
    }

    render(<Harness />);
    await waitFor(() =>
      expect(window.history.state.__stationDialog).toBeTruthy(),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Close now' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() =>
      expect(window.history.state.__stationDialog).toBeUndefined(),
    );

    // The layer is the newest entry and nothing moved the URL underneath it,
    // so folding it must not cost the page a history entry.
    expect(back).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe('/dialog-test');
  });

  test('a URL changed while the dialog is open survives its ordinary close', async () => {
    setMobileViewport(false);
    const back = vi.spyOn(window.history, 'back');

    function Harness() {
      const [open, setOpen] = useState(true);
      return open ? (
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="Param picker"
          onClose={() => setOpen(false)}
        >
          <button
            type="button"
            onClick={() => {
              // The shape `navigationStore.updateParams` writes: a
              // `replaceState` onto whichever entry is live — here the
              // dialog's own — spreading the existing state, so the layer's
              // marker rides along with the new URL.
              const url = new URL(window.location.href);
              url.searchParams.set('chat', 'session-new');
              window.history.replaceState(
                {
                  ...(window.history.state ?? {}),
                  __stationNavigationIndex: 0,
                },
                '',
                url.toString(),
              );
              setOpen(false);
            }}
          >
            Pick and close
          </button>
        </ResponsiveDialogSurface>
      ) : null;
    }

    window.history.replaceState({}, '', '/dialog-test?chat=session-old');
    render(<Harness />);
    await waitFor(() =>
      expect(window.history.state.__stationDialog).toBeTruthy(),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Pick and close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() =>
      expect(window.history.state.__stationDialog).toBeUndefined(),
    );

    expect(new URLSearchParams(window.location.search).get('chat')).toBe(
      'session-new',
    );
    // Travelling back here would land on the entry underneath, which still
    // holds the pre-dialog URL, silently undoing the selection.
    expect(back).not.toHaveBeenCalled();
    // Still the 0 this test wrote: nothing in this suite's module graph loads
    // the navigation store, so the collapse takes the unregistered-adopter
    // fallback and re-stamps no index. Production loads the store and would
    // read 1 here. If the store ever enters this graph, that is why this reds.
    expect(window.history.state.__stationNavigationIndex).toBe(0);
  });

  test('browser Back still leaves the entry underneath after a URL change', async () => {
    setMobileViewport(false);

    function Harness() {
      const [open, setOpen] = useState(true);
      return open ? (
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="Back picker"
          onClose={() => setOpen(false)}
        >
          <p>Open</p>
        </ResponsiveDialogSurface>
      ) : null;
    }

    window.history.replaceState({}, '', '/dialog-test?chat=session-old');
    render(<Harness />);
    await waitFor(() =>
      expect(window.history.state.__stationDialog).toBeTruthy(),
    );

    const url = new URL(window.location.href);
    url.searchParams.set('chat', 'session-new');
    window.history.replaceState(
      { ...(window.history.state ?? {}) },
      '',
      url.toString(),
    );

    // Back is the user asking for the entry underneath; it keeps the
    // pre-dialog URL, and the dialog closes without any further travel.
    window.history.back();
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Back picker' })).toBeNull(),
    );
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get('chat')).toBe(
        'session-old',
      ),
    );
    expect(window.history.state.__stationDialog).toBeUndefined();
  });

  test('route navigation closes a dialog and skips its orphaned history entry', async () => {
    setMobileViewport(false);

    function Harness() {
      const [open, setOpen] = useState(true);
      return open ? (
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="Navigating picker"
          onClose={() => setOpen(false)}
        >
          <p>Open</p>
        </ResponsiveDialogSurface>
      ) : null;
    }

    render(<Harness />);
    await act(async () => {
      window.history.pushState({}, '', '/after-dialog');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    window.history.back();
    await waitFor(() => expect(window.location.pathname).toBe('/dialog-test'));
  });

  test('StrictMode owns one history entry during effect replay', async () => {
    setMobileViewport(false);
    const pushState = vi.spyOn(window.history, 'pushState');

    render(
      <StrictMode>
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="Strict picker"
          onClose={vi.fn()}
        >
          <p>Stable</p>
        </ResponsiveDialogSurface>
      </StrictMode>,
    );

    await waitFor(() => expect(pushState).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('dialog', { name: 'Strict picker' })).toBeTruthy();
  });

  test('route-owned dialogs do not add a duplicate history entry', async () => {
    setMobileViewport(false);
    const pushState = vi.spyOn(window.history, 'pushState');

    render(
      <ResponsiveDialogSurface
        layer="dialog"
        ariaLabel="Route picker"
        historyMode="route"
        onClose={vi.fn()}
      >
        <p>Route owns this entry</p>
      </ResponsiveDialogSurface>,
    );

    await Promise.resolve();
    expect(pushState).not.toHaveBeenCalled();
  });

  /**
   * #2414. A route outlet swaps its view for another state of the same URL on
   * data arrival — Home for its pending skeleton — and an open dialog goes
   * down with it. Travelling back from that cleanup is asynchronous, and in a
   * browser the traversal cancels whatever navigation the user started before
   * it lands (the page stayed on `/`). jsdom cannot show that cancellation (its
   * pushState clears queued traversals instead), so this pins the cause: the
   * removal must start no traversal at all, which is observable as the
   * popstate the app would receive.
   */
  test('a dialog removed with its view starts no history traversal, and the dialog that reopens adopts its layer', async () => {
    setMobileViewport(false);
    let setViewShown!: (shown: boolean) => void;

    function ChapterLike() {
      const [open, setOpen] = useState(true);
      return open ? (
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="First run"
          onClose={() => setOpen(false)}
        >
          <p>Chapter</p>
        </ResponsiveDialogSurface>
      ) : (
        <p>Chapter closed</p>
      );
    }

    function Outlet() {
      const [shown, setShown] = useState(true);
      setViewShown = setShown;
      return shown ? (
        <DialogHistoryHostBoundary>
          <ChapterLike />
        </DialogHistoryHostBoundary>
      ) : (
        <p>Loading your workspace</p>
      );
    }

    window.history.replaceState({}, '', '/earlier');
    window.history.pushState({}, '', '/dialog-test');
    render(<Outlet />);
    await waitFor(() =>
      expect(window.history.state.__stationDialog).toBeTruthy(),
    );
    const lengthWithLayer = window.history.length;
    const pops = recordPopStates();

    try {
      await act(async () => setViewShown(false));
      await flushHistoryTraversals();

      expect(screen.queryByRole('dialog', { name: 'First run' })).toBeNull();
      expect(pops.landed).toEqual([]);
      expect(window.location.pathname).toBe('/dialog-test');

      // The view comes back and re-opens its dialog, which takes over the
      // layer left behind instead of stacking a second one on it.
      await act(async () => setViewShown(true));
      await flushHistoryTraversals();
      expect(screen.getByRole('dialog', { name: 'First run' })).toBeTruthy();
      expect(window.history.length).toBe(lengthWithLayer);
      expect(pops.landed).toEqual([]);

      // One Back closes it without leaving the page, and the next one leaves:
      // nothing stale is left between the dialog and the page before it.
      window.history.back();
      await waitFor(() =>
        expect(screen.queryByRole('dialog', { name: 'First run' })).toBeNull(),
      );
      expect(window.location.pathname).toBe('/dialog-test');
      window.history.back();
      await waitFor(() => expect(window.location.pathname).toBe('/earlier'));
    } finally {
      pops.stop();
    }
  });

  test('a dialog its surviving view closes still folds its layer, under StrictMode', async () => {
    setMobileViewport(false);

    function ChapterLike() {
      const [open, setOpen] = useState(true);
      return open ? (
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="First run"
          onClose={() => setOpen(false)}
        >
          <button type="button" onClick={() => setOpen(false)}>
            Not now
          </button>
        </ResponsiveDialogSurface>
      ) : (
        <p>Chapter closed</p>
      );
    }

    render(
      <StrictMode>
        <DialogHistoryHostBoundary>
          <ChapterLike />
        </DialogHistoryHostBoundary>
      </StrictMode>,
    );
    await waitFor(() =>
      expect(window.history.state.__stationDialog).toBeTruthy(),
    );
    const pops = recordPopStates();

    try {
      fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
      await flushHistoryTraversals();

      // The same flush the removal test relies on does see a traversal when
      // one is started: the view survived, so this close is the user's, and
      // it pops the dialog's layer rather than leaving it behind — including
      // after StrictMode replayed the boundary's own unmount.
      expect(screen.getByText('Chapter closed')).toBeTruthy();
      expect(pops.landed).toEqual(['/dialog-test']);
      expect(window.history.state.__stationDialog).toBeUndefined();
    } finally {
      pops.stop();
    }
  });

  test('desktop anchoring exposes trigger geometry as overlay vars', () => {
    setMobileViewport(false);
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    anchor.getBoundingClientRect = () =>
      ({ top: 600, left: 40, right: 120, bottom: 632 }) as DOMRect;
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1440,
    });

    render(
      <ResponsiveDialogSurface
        layer="popover"
        ariaLabel="Anchored picker"
        anchorRef={{ current: anchor }}
        onClose={vi.fn()}
      >
        <p>Anchored</p>
      </ResponsiveDialogSurface>,
    );

    const overlay = document.querySelector<HTMLElement>(
      '.responsive-surface-overlay',
    )!;
    expect(
      screen
        .getByRole('dialog', { name: 'Anchored picker' })
        .getAttribute('aria-modal'),
    ).toBe('true');
    expect(overlay.getAttribute('data-responsive-layer')).toBe('popover');
    expect(overlay.hasAttribute('data-anchored')).toBe(true);
    expect(overlay.style.getPropertyValue('--responsive-anchor-top')).toBe(
      '600px',
    );
    expect(overlay.style.getPropertyValue('--responsive-anchor-left')).toBe(
      '40px',
    );
    expect(overlay.style.getPropertyValue('--responsive-anchor-right')).toBe(
      '1320px',
    );
    anchor.remove();
  });

  test('window resize re-measures the anchor; a detached anchor clears it', async () => {
    setMobileViewport(false);
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    let top = 600;
    anchor.getBoundingClientRect = () =>
      ({ top, left: 40, right: 120, bottom: top + 32 }) as DOMRect;

    render(
      <ResponsiveDialogSurface
        layer="dialog"
        ariaLabel="Live-anchored picker"
        anchorRef={{ current: anchor }}
        onClose={vi.fn()}
      >
        <p>Anchored</p>
      </ResponsiveDialogSurface>,
    );
    const overlay = document.querySelector<HTMLElement>(
      '.responsive-surface-overlay',
    )!;
    expect(overlay.style.getPropertyValue('--responsive-anchor-top')).toBe(
      '600px',
    );

    top = 480;
    fireEvent.resize(window);
    await waitFor(() =>
      expect(overlay.style.getPropertyValue('--responsive-anchor-top')).toBe(
        '480px',
      ),
    );

    anchor.remove();
    fireEvent.resize(window);
    await waitFor(() => {
      expect(overlay.hasAttribute('data-anchored')).toBe(false);
      expect(overlay.style.getPropertyValue('--responsive-anchor-top')).toBe(
        '',
      );
    });
  });

  test('mobile ignores the anchor and keeps sheet geometry', () => {
    setMobileViewport(true);
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);

    render(
      <ResponsiveDialogSurface
        layer="popover"
        ariaLabel="Sheet picker"
        anchorRef={{ current: anchor }}
        onClose={vi.fn()}
      >
        <p>Sheet</p>
      </ResponsiveDialogSurface>,
    );

    const overlay = document.querySelector<HTMLElement>(
      '.responsive-surface-overlay',
    )!;
    expect(
      screen
        .getByRole('dialog', { name: 'Sheet picker' })
        .getAttribute('aria-modal'),
    ).toBe('true');
    expect(overlay.getAttribute('data-responsive-layer')).toBe('dialog');
    expect(overlay.hasAttribute('data-anchored')).toBe(false);
    expect(overlay.style.getPropertyValue('--responsive-anchor-top')).toBe('');
    anchor.remove();
  });

  describe('a popover opened from a higher-layer host', () => {
    beforeEach(() => {
      setMobileViewport(false);
      document.documentElement.style.setProperty(
        '--layer-surface-popover',
        '9250',
      );
    });
    afterEach(() => {
      document.documentElement.style.removeProperty('--layer-surface-popover');
    });

    const raisedLayerOf = (name: string) =>
      screen
        .getByRole('dialog', { name })
        .closest<HTMLElement>('.responsive-surface-overlay')
        ?.style.getPropertyValue('--responsive-host-raised-layer');

    /** A dialog-layer host with a picker opened from a trigger inside it. */
    function PickerInDialog({ hostLayer }: { hostLayer: number }) {
      const trigger = useRef<HTMLButtonElement>(null);
      const [open, setOpen] = useState(false);
      return (
        <ResponsiveDialogSurface
          layer="dialog"
          ariaLabel="New automation"
          onClose={vi.fn()}
          // jsdom loads no stylesheet; the overlay's layer is stated here.
          overlayStyle={{ zIndex: hostLayer }}
        >
          <button ref={trigger} type="button" onClick={() => setOpen(true)}>
            Agent
          </button>
          {open && (
            <ResponsiveDialogSurface
              layer="popover"
              ariaLabel="Choose Agent"
              anchorRef={trigger}
              onClose={() => setOpen(false)}
            >
              <p>Agents</p>
            </ResponsiveDialogSurface>
          )}
        </ResponsiveDialogSurface>
      );
    }

    test('paints just above a dialog host instead of behind it', () => {
      render(<PickerInDialog hostLayer={10000} />);
      fireEvent.click(screen.getByRole('button', { name: 'Agent' }));
      expect(raisedLayerOf('Choose Agent')).toBe('10001');
    });

    test('paints above a system-layer host too', () => {
      render(<PickerInDialog hostLayer={20000} />);
      fireEvent.click(screen.getByRole('button', { name: 'Agent' }));
      expect(raisedLayerOf('Choose Agent')).toBe('20001');
    });

    test('finds a host through the React tree when it has no anchor', () => {
      // An unanchored popover has no trigger whose DOM ancestry can be read;
      // the overlay chain still names the dialog it was opened from.
      function MenuInDialog() {
        const [open, setOpen] = useState(false);
        return (
          <ResponsiveDialogSurface
            layer="dialog"
            ariaLabel="Host"
            onClose={vi.fn()}
            overlayStyle={{ zIndex: 10000 }}
          >
            <button type="button" onClick={() => setOpen(true)}>
              More
            </button>
            {open && (
              <ResponsiveDialogSurface
                layer="popover"
                ariaLabel="Unanchored"
                onClose={() => setOpen(false)}
              >
                <p>Menu</p>
              </ResponsiveDialogSurface>
            )}
          </ResponsiveDialogSurface>
        );
      }
      render(<MenuInDialog />);
      fireEvent.click(screen.getByRole('button', { name: 'More' }));
      expect(raisedLayerOf('Unanchored')).toBe('10001');
    });

    test('keeps the popover layer under a lower host', () => {
      const anchor = document.createElement('button');
      document.body.appendChild(anchor);
      render(
        <ResponsiveDialogSurface
          layer="popover"
          ariaLabel="Composer picker"
          anchorRef={{ current: anchor }}
          onClose={vi.fn()}
        >
          <p>Models</p>
        </ResponsiveDialogSurface>,
      );
      expect(raisedLayerOf('Composer picker')).toBe('');
      anchor.remove();
    });
  });
});

describe('the phone sheet drag handle', () => {
  /** jsdom has no layout: dock the panel to its overlay's bottom edge. */
  function dockPanel() {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: Element) {
        const panel = this.classList.contains('fixture-panel');
        return DOMRect.fromRect({
          x: 0,
          y: panel ? 400 : 0,
          width: 390,
          height: panel ? 300 : 700,
        });
      },
    );
  }

  beforeEach(() => {
    deviceSettingsStore.set('developerToolsEnabled', false);
    deviceSettingsStore.set('experimentalSheetGesturesEnabled', false);
  });

  test('a dismissible phone dialog carries the handle with the Sheet gestures preview off', async () => {
    setMobileViewport(true);
    dockPanel();
    render(
      <ResponsiveDialogSurface
        layer="dialog"
        historyMode="none"
        ariaLabel="Phone sheet"
        onClose={vi.fn()}
        panelClassName="fixture-panel"
      >
        <p>Sheet</p>
      </ResponsiveDialogSurface>,
    );
    await waitFor(() =>
      expect(document.querySelector('[data-sheet-handle]')).not.toBeNull(),
    );
  });

  test('no handle on a desktop dialog, an alert dialog, or one that opts out', () => {
    dockPanel();
    const sheet = (props: { role?: 'alertdialog'; sheetGesture?: false }) =>
      render(
        <ResponsiveDialogSurface
          layer="dialog"
          historyMode="none"
          ariaLabel="Phone sheet"
          onClose={vi.fn()}
          panelClassName="fixture-panel"
          {...props}
        >
          <p>Sheet</p>
        </ResponsiveDialogSurface>,
      );
    setMobileViewport(false);
    sheet({}).unmount();
    expect(document.querySelector('[data-sheet-handle]')).toBeNull();
    setMobileViewport(true);
    const alert = sheet({ role: 'alertdialog' });
    expect(document.querySelector('[data-sheet-handle]')).toBeNull();
    alert.unmount();
    sheet({ sheetGesture: false });
    expect(document.querySelector('[data-sheet-handle]')).toBeNull();
  });

  test('ResponsiveDialogHeader renders the title and close button as the only two children, close button last', () => {
    render(
      <ResponsiveDialogHeader
        title="Switch project"
        closeLabel="Close project switcher"
        onClose={vi.fn()}
      />,
    );
    const header = screen
      .getByText('Switch project')
      .closest('.responsive-dialog-header') as HTMLElement;
    expect(header).toBeTruthy();
    expect(header.children).toHaveLength(2);
    expect(header.children[1].tagName).toBe('BUTTON');
    expect(header.children[1].getAttribute('aria-label')).toBe(
      'Close project switcher',
    );
  });
});
