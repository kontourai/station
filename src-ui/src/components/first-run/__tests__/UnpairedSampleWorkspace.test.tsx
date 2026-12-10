/**
 * @vitest-environment jsdom
 */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { firstRunStore } from '../first-run-store';
import { FIRST_RUN_TOUR_STEPS } from '../tour-steps';
import { UnpairedSampleWorkspace } from '../UnpairedSampleWorkspace';

function TourEntry() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Start tour
      </button>
      {open && <UnpairedSampleWorkspace onConnect={vi.fn()} />}
    </>
  );
}

beforeEach(() => {
  firstRunStore.reset();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('UnpairedSampleWorkspace', () => {
  test('starts the receipts tour on a labeled sample card', async () => {
    render(<UnpairedSampleWorkspace onConnect={vi.fn()} />);

    expect(screen.getByTestId('unpaired-sample-workspace')).toBeTruthy();
    expect(
      screen.getByText(/Explore Getting started with sample data/),
    ).toBeTruthy();
    expect(
      screen.getByTestId(
        `unpaired-sample-surface-${FIRST_RUN_TOUR_STEPS[0].anchor}`,
      ),
    ).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId('first-run-coachmark')).toBeTruthy();
    });
    expect(screen.getByText(FIRST_RUN_TOUR_STEPS[0].title)).toBeTruthy();
    expect(firstRunStore.getSnapshot()).toEqual({
      chapter: 'tour',
      tourStepId: FIRST_RUN_TOUR_STEPS[0].id,
    });
  });

  test('walks every tour step and keeps an anchor on the sample card', async () => {
    render(<UnpairedSampleWorkspace onConnect={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByTestId('first-run-coachmark')).toBeTruthy();
    });

    for (const [index, step] of FIRST_RUN_TOUR_STEPS.entries()) {
      expect(
        screen
          .getByTestId(`unpaired-sample-surface-${step.anchor}`)
          .getAttribute('data-first-run-anchor'),
      ).toBe(step.anchor);
      expect(screen.getByText(step.title)).toBeTruthy();
      if (index < FIRST_RUN_TOUR_STEPS.length - 1) {
        fireEvent.click(screen.getByRole('button', { name: 'Next' }));
      }
    }
  });

  test.each([
    ['Open sample inbox', 'Review the draft'],
    ['Open sample Schedule', 'Weekly digest'],
  ])('%s opens its sample from Customize', async (shortcut, heading) => {
    render(<UnpairedSampleWorkspace onConnect={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Customize' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Skip the tour' }),
    );
    fireEvent.click(screen.getByRole('button', { name: shortcut }));

    expect(document.activeElement).toBe(
      screen.getByRole('heading', { name: heading }),
    );
  });

  test('skip ends the tour without pairing and leaves connect available', async () => {
    const onConnect = vi.fn();
    render(<UnpairedSampleWorkspace onConnect={onConnect} />);
    await waitFor(() => {
      expect(screen.getByTestId('first-run-coachmark')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Skip the tour' }));

    expect(screen.queryByTestId('first-run-coachmark')).toBeNull();
    expect(firstRunStore.getSnapshot().chapter).toBe('done');
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Connect your Station' })[0],
    );
    expect(onConnect).toHaveBeenCalledTimes(1);
  });

  test('wraps Tab and returns focus to the tour opener when Escape ends a later step', async () => {
    const user = userEvent.setup();
    render(<TourEntry />);
    const opener = screen.getByRole('button', { name: 'Start tour' });
    await user.click(opener);
    const firstStep = screen.getByRole('dialog', {
      name: FIRST_RUN_TOUR_STEPS[0].title,
    });
    await user.click(within(firstStep).getByRole('button', { name: 'Next' }));

    const secondStep = screen.getByRole('dialog', {
      name: FIRST_RUN_TOUR_STEPS[1].title,
    });
    expect(document.activeElement).toBe(secondStep);
    const skip = within(secondStep).getByRole('button', {
      name: 'Skip the tour',
    });
    const next = within(secondStep).getByRole('button', { name: 'Next' });
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(next);
    await user.tab();
    expect(document.activeElement).toBe(skip);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(next);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });
});

test('sample shows chat and tool history, and a local review action', async () => {
  const fetchSpy = vi.spyOn(globalThis, 'fetch');
  render(<UnpairedSampleWorkspace onConnect={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Skip the tour' }));
  expect(
    screen.getByRole('main', { name: 'Sample conversation' }),
  ).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Read 4 files' }));
  expect(await screen.findByText('Read monday.md')).toBeTruthy();
  fireEvent.click(
    screen.getByRole('button', { name: 'Close tool call details' }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Approve sample draft' }));
  expect(
    screen.getByText('Sample decision recorded. Nothing was shared.'),
  ).toBeTruthy();
  expect(fetchSpy).not.toHaveBeenCalled();
  fetchSpy.mockRestore();
});
