/**
 * @vitest-environment jsdom
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, test, vi } from 'vitest';
import { Dialog } from '../components/Dialog';

const INDEX_CSS = readFileSync(
  join(import.meta.dirname, '..', 'index.css'),
  'utf8',
);

describe('Dialog — the one Station dialog chrome (SHELL-02)', () => {
  test('renders eyebrow, title, subtitle, close X, body and footer in one contract', () => {
    render(
      <Dialog
        eyebrow="Project setup"
        title="New Project"
        subtitle="Point Station at a directory."
        closeLabel="Close new project"
        onClose={vi.fn()}
        footer={<button type="button">Create</button>}
      >
        <p>body</p>
      </Dialog>,
    );

    expect(screen.getByText('Project setup')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'New Project' })).toBeTruthy();
    expect(screen.getByText('Point Station at a directory.')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Close new project' }),
    ).toBeTruthy();
    expect(document.querySelector('.station-dialog__body')).toBeTruthy();
    expect(document.querySelector('.station-dialog__footer')).toBeTruthy();
  });

  test('the body is a keyboard stop only while its content overflows', () => {
    const sizes = { scrollHeight: 100, clientHeight: 400 };
    const scroll = vi
      .spyOn(HTMLElement.prototype, 'scrollHeight', 'get')
      .mockImplementation(() => sizes.scrollHeight);
    const client = vi
      .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
      .mockImplementation(() => sizes.clientHeight);
    try {
      const view = render(
        <Dialog title="Short" closeLabel="Close short" onClose={vi.fn()}>
          <p>fits</p>
        </Dialog>,
      );
      const body = () =>
        document.querySelector('.station-dialog__body') as HTMLElement;
      // Nothing to scroll: the body is not in the Tab order.
      expect(body().hasAttribute('tabindex')).toBe(false);
      sizes.scrollHeight = 900;
      view.rerender(
        <Dialog title="Short" closeLabel="Close short" onClose={vi.fn()}>
          <p>fits</p>
          <p>and then it grows</p>
        </Dialog>,
      );
      expect(body().getAttribute('tabindex')).toBe('0');
    } finally {
      scroll.mockRestore();
      client.mockRestore();
    }
  });

  test('a child that grows or shrinks by its own state moves the stop with it (Dialog is not re-rendered)', async () => {
    const sizes = { scrollHeight: 100, clientHeight: 400 };
    const scroll = vi
      .spyOn(HTMLElement.prototype, 'scrollHeight', 'get')
      .mockImplementation(() => sizes.scrollHeight);
    const client = vi
      .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
      .mockImplementation(() => sizes.clientHeight);
    function Result() {
      const [long, setLong] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setLong((value) => !value)}>
            toggle
          </button>
          {long && <p>a long result arrives</p>}
        </>
      );
    }
    try {
      render(
        <Dialog title="Output" closeLabel="Close output" onClose={vi.fn()}>
          <Result />
        </Dialog>,
      );
      const body = () =>
        document.querySelector('.station-dialog__body') as HTMLElement;
      expect(body().hasAttribute('tabindex')).toBe(false);
      // The child updates by itself: the extent grows, the box stays capped.
      sizes.scrollHeight = 900;
      fireEvent.click(screen.getByRole('button', { name: 'toggle' }));
      await waitFor(() => expect(body().getAttribute('tabindex')).toBe('0'));
      // …and gives the stop back when the content shrinks again.
      sizes.scrollHeight = 100;
      fireEvent.click(screen.getByRole('button', { name: 'toggle' }));
      await waitFor(() => expect(body().hasAttribute('tabindex')).toBe(false));
    } finally {
      scroll.mockRestore();
      client.mockRestore();
    }
  });

  test('the title names the dialog for assistive tech', () => {
    render(
      <Dialog
        title="Delete Job"
        closeLabel="Close delete job"
        onClose={vi.fn()}
      >
        <p>body</p>
      </Dialog>,
    );

    const dialog = screen.getByRole('dialog');
    const labelledBy = dialog.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    expect(document.getElementById(labelledBy!)?.textContent).toBe(
      'Delete Job',
    );
  });

  test('every dialog gets a close X — Delete Job was the one that did not', () => {
    const onClose = vi.fn();
    render(
      <Dialog
        title="Delete Job"
        closeLabel="Close delete job"
        onClose={onClose}
      >
        <p>body</p>
      </Dialog>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Close delete job' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  /**
   * The `.responsive-dialog-header` incident, generalised: chrome defined in a
   * lazily imported stylesheet renders unstyled for whichever consumer opens
   * first, which is the one time it matters. `Dialog` is imported by dialogs
   * that live in lazy chunks, so its styles must be in the eager sheet.
   */
  test('the chrome is defined in the eagerly loaded index.css', () => {
    for (const selector of [
      '.station-dialog {',
      '.station-dialog__header {',
      '.station-dialog__body {',
      '.station-dialog__footer {',
      '.station-dialog__eyebrow {',
      '.station-dialog__overlay {',
    ]) {
      expect(INDEX_CSS, `${selector} must be in index.css`).toContain(selector);
    }
  });
});
