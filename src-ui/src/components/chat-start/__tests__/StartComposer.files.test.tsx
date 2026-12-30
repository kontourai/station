// @vitest-environment jsdom
/**
 * The start composer takes files the way the chat composer does: a pasted
 * image (the clipboard's file items) joins the start's files instead of the
 * text, and each file can be removed before Start.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { PreviewProvider } from '../../../contexts/PreviewContext';
import { MOBILE_MEDIA_QUERY } from '../../../hooks/useIsMobile';
import { recoverLazyBoundaries } from '../../recoverLazyBoundaries';
import { StartComposer, type StartComposerFiles } from '../StartComposer';

afterEach(cleanup);

function renderComposer(
  files?: StartComposerFiles,
  wrap: (node: ReactNode) => ReactNode = (node) => node,
) {
  render(
    wrap(
      <StartComposer
        prompt="look"
        onPromptChange={() => undefined}
        agent={{ status: 'ready', needsSetup: false }}
        onOpenAgents={() => undefined}
        project={{ status: 'ready', label: 'No project', isGlobal: true }}
        onOpenProject={() => undefined}
        canStart
        pending={false}
        onStart={() => undefined}
        files={files}
      />,
    ),
  );
  return screen.getByRole('textbox', { name: 'What would you like done?' });
}

function clipboardWith(items: Array<{ kind: string; file?: File }>) {
  return {
    items: items.map((item) => ({
      kind: item.kind,
      getAsFile: () => item.file ?? null,
    })),
    files: [],
  };
}

describe('StartComposer files', () => {
  test('a pasted image joins the start’s files, not its text', () => {
    const onAdd = vi.fn();
    const field = renderComposer({ list: [], onAdd, onRemove: vi.fn() });
    const image = new File([new Uint8Array([1])], 'clip.png', {
      type: 'image/png',
    });
    const pasted = fireEvent.paste(field, {
      clipboardData: clipboardWith([{ kind: 'file', file: image }]),
    });
    expect(onAdd).toHaveBeenCalledWith([image]);
    // Handled: the browser's own paste did not also run.
    expect(pasted).toBe(false);
  });

  test('a plain-text paste is left to the field', () => {
    const onAdd = vi.fn();
    const field = renderComposer({ list: [], onAdd, onRemove: vi.fn() });
    const pasted = fireEvent.paste(field, {
      clipboardData: clipboardWith([{ kind: 'string' }]),
    });
    expect(onAdd).not.toHaveBeenCalled();
    expect(pasted).toBe(true);
  });

  test('each file is listed with its own remove', () => {
    const onRemove = vi.fn();
    renderComposer({
      list: [new File(['a'], 'a.txt'), new File(['b'], 'b.txt')],
      onAdd: vi.fn(),
      onRemove,
    });
    expect(
      screen
        .getByRole('list', { name: 'Files for this chat' })
        .querySelectorAll('li'),
    ).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Remove b.txt' }));
    expect(onRemove).toHaveBeenCalledWith(1);
    expect(screen.getByRole('button', { name: 'Attach files' })).toBeTruthy();
  });

  test('an image’s thumbnail opens the same previewer as a sent image', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    const createObjectURL = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:start-shot');
    const revokeObjectURL = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined);
    try {
      renderComposer(
        {
          list: [new File(['x'], 'shot.png', { type: 'image/png' })],
          onAdd: vi.fn(),
          onRemove: vi.fn(),
        },
        (node) => <PreviewProvider>{node}</PreviewProvider>,
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Preview shot.png' }),
      );
      const dialog = await screen.findByRole('dialog', { name: 'Preview' });
      expect(within(dialog).getByText('shot.png')).toBeTruthy();
    } finally {
      createObjectURL.mockRestore();
      revokeObjectURL.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  test('without a files owner there is no paperclip and paste is the field’s', () => {
    const field = renderComposer(undefined);
    expect(screen.queryByRole('button', { name: 'Attach files' })).toBeNull();
    const pasted = fireEvent.paste(field, {
      clipboardData: clipboardWith([
        { kind: 'file', file: new File(['x'], 'x.png') },
      ]),
    });
    expect(pasted).toBe(true);
  });
});

describe('StartComposer file drops', () => {
  test.each(['files', 'items'])(
    'accepts a screenshot from %s once across nested drop owners',
    (source) => {
      const parent = vi.fn();
      const onAdd = vi.fn();
      const image = new File(['image'], 'screenshot.png', {
        type: 'image/png',
      });
      render(
        <section aria-label="Outer drop owner" onDrop={parent}>
          <StartComposer
            prompt="Keep this draft"
            onPromptChange={vi.fn()}
            agent={{ status: 'ready', needsSetup: false }}
            onOpenAgents={vi.fn()}
            project={{ status: 'ready', label: 'No project', isGlobal: true }}
            onOpenProject={vi.fn()}
            canStart
            pending={false}
            onStart={vi.fn()}
            files={{ list: [], onAdd, onRemove: vi.fn() }}
          />
        </section>,
      );
      const field = screen.getByRole('textbox');
      const dataTransfer = {
        types: ['Files'],
        files: source === 'files' ? [image] : [],
        items:
          source === 'items' ? [{ kind: 'file', getAsFile: () => image }] : [],
      };
      expect(fireEvent.dragOver(field, { dataTransfer })).toBe(false);
      fireEvent.dragEnter(field, { dataTransfer });
      expect(screen.getByText(/^Drop images/).getAttribute('role')).toBe(
        'status',
      );
      expect(fireEvent.drop(field, { dataTransfer })).toBe(false);
      expect(onAdd).toHaveBeenCalledExactlyOnceWith([image]);
      expect(parent).not.toHaveBeenCalled();
      expect(screen.queryByText(/^Drop images/)).toBeNull();
      expect(field).toHaveProperty('value', 'Keep this draft');
      expect(document.activeElement).toBe(field);
    },
  );

  test('plain text drops are left to the editor', () => {
    const onAdd = vi.fn();
    const field = renderComposer({ list: [], onAdd, onRemove: vi.fn() });
    const dataTransfer = { types: ['text/plain'], items: [], files: [] };
    expect(fireEvent.dragOver(field, { dataTransfer })).toBe(true);
    expect(fireEvent.drop(field, { dataTransfer })).toBe(true);
    expect(onAdd).not.toHaveBeenCalled();
  });

  test('a folder drop explains the refusal instead of attaching it', () => {
    const onAdd = vi.fn();
    const field = renderComposer({ list: [], onAdd, onRemove: vi.fn() });
    fireEvent.drop(field, {
      dataTransfer: {
        types: ['Files'],
        files: [],
        items: [
          { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }) },
        ],
      },
    });
    expect(screen.getByRole('alert').textContent).toContain(
      'Folders cannot be attached',
    );
    expect(onAdd).not.toHaveBeenCalled();
  });

  test('shows a pasted screenshot and releases its preview when removed', () => {
    const create = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:screenshot');
    const revoke = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined);
    function Draft() {
      const [list, setList] = useState<File[]>([]);
      return (
        <StartComposer
          prompt="look"
          onPromptChange={vi.fn()}
          agent={{ status: 'ready', needsSetup: false }}
          onOpenAgents={vi.fn()}
          project={{ status: 'ready', label: 'No project', isGlobal: true }}
          onOpenProject={vi.fn()}
          canStart
          pending={false}
          onStart={vi.fn()}
          files={{
            list,
            onAdd: (added) => setList((current) => [...current, ...added]),
            onRemove: (index) =>
              setList((current) =>
                current.filter((_, position) => position !== index),
              ),
          }}
        />
      );
    }
    render(<Draft />);
    const image = new File(['image'], 'screenshot.png', { type: 'image/png' });
    fireEvent.paste(screen.getByRole('textbox'), {
      clipboardData: clipboardWith([{ kind: 'file', file: image }]),
    });
    expect(
      screen.getByRole('img', { name: 'screenshot.png' }).getAttribute('src'),
    ).toBe('blob:screenshot');
    expect(create).toHaveBeenCalledWith(image);
    fireEvent.click(
      screen.getByRole('button', { name: 'Remove screenshot.png' }),
    );
    expect(screen.queryByRole('img')).toBeNull();
    expect(revoke).toHaveBeenCalledWith('blob:screenshot');
  });
});

test('a touch browser with clipboard image support has Attach but no paste button', () => {
  const priorClipboard = Object.getOwnPropertyDescriptor(
    navigator,
    'clipboard',
  );
  const priorMedia = window.matchMedia;
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { read: vi.fn() },
  });
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query === '(pointer: coarse)',
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  try {
    renderComposer({ list: [], onAdd: vi.fn(), onRemove: vi.fn() });
    expect(screen.getByRole('button', { name: 'Attach files' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Paste image' })).toBeNull();
  } finally {
    cleanup();
    window.matchMedia = priorMedia;
    if (priorClipboard)
      Object.defineProperty(navigator, 'clipboard', priorClipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});

test('a failed phone actions import recovers on the same draft', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === MOBILE_MEDIA_QUERY,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.doMock('../StartActions', () => {
    throw new TypeError('Failed to fetch dynamically imported module');
  });
  try {
    const field = renderComposer({
      list: [],
      onAdd: vi.fn(),
      onRemove: vi.fn(),
    });
    const add = screen.getByRole('button', { name: 'Composer actions' });
    fireEvent.click(add);
    const notice = await screen.findByText("Couldn't load this. Trying again.");
    const waiting = screen.getByRole('dialog', { name: 'Composer actions' });
    expect(waiting.contains(notice)).toBe(true);
    expect(
      within(waiting).getByRole('button', { name: 'Close actions menu' }),
    ).toBeTruthy();
    expect(screen.queryByRole('menu')).toBeNull();

    // The connection returns. Ask the same boundary to import the real menu.
    vi.doUnmock('../StartActions');
    await act(async () => recoverLazyBoundaries());
    const menu = await screen.findByRole('menu', { name: 'Composer actions' });
    const attach = within(menu).getByRole('menuitem', { name: 'Attach files' });
    expect(within(menu).getAllByRole('menuitem')[0]).toBe(attach);
    expect(notice.isConnected).toBe(false);
    expect(screen.getByDisplayValue('look')).toBe(field);
    fireEvent.click(screen.getByRole('button', { name: 'Close actions menu' }));
    expect(add.getAttribute('aria-expanded')).toBe('false');
  } finally {
    vi.doUnmock('../StartActions');
    vi.unstubAllGlobals();
  }
});
