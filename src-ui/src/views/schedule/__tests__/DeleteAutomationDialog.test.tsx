/** @vitest-environment jsdom */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { DeleteAutomationDialog } from '../DeleteAutomationDialog';

afterEach(cleanup);

const dialog = (pending: boolean, outcome: object) =>
  render(
    <DeleteAutomationDialog
      label="Digest"
      canPause
      pending={pending}
      outcome={outcome as never}
      onCheck={vi.fn()}
      onPause={vi.fn()}
      onDelete={vi.fn()}
      onCancel={vi.fn()}
    />,
  );

test('a delete that is pending is said once, by the chip: the button keeps its label, off and busy', () => {
  dialog(true, { kind: 'saving' });
  const footer = document.querySelector('.station-dialog__footer')!;
  expect(footer.textContent?.match(/Deleting…/g)).toHaveLength(1);
  const button = screen.getByRole('button', {
    name: 'Delete',
  }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(button.getAttribute('aria-busy')).toBe('true');
  expect(button.querySelector('.button__spinner')).toBeNull();
});

test('the chip leads the footer as its own child', () => {
  dialog(false, { kind: 'unconfirmed' });
  const chip = document.querySelector('.write-outcome')!;
  expect(chip.classList.contains('write-outcome--lead')).toBe(true);
  expect(chip.parentElement).toBe(chip.closest('.station-dialog__footer'));
});
