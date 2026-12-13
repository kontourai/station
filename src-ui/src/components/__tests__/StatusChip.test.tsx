/** @vitest-environment jsdom */

import { render, screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { Count } from '../Count';
import { StatusChip } from '../StatusChip';
import { Tag } from '../Tag';

describe('StatusChip', () => {
  test.each([
    ['positive', 'Signed in'],
    ['caution', 'Needs you'],
    ['negative', 'Failed'],
    ['active', 'Running'],
    ['neutral', 'Off'],
  ] as const)(
    'renders the %s tone with its words and a decorative dot',
    (tone, words) => {
      render(<StatusChip tone={tone}>{words}</StatusChip>);
      const chip = screen.getByText(words);
      expect(chip.className).toBe(`status-pill status-pill--${tone}`);
      expect(
        chip.querySelector('.status-pill__dot')?.getAttribute('aria-hidden'),
      ).toBe('true');
      expect(chip.textContent).toBe(words);
    },
  );

  test('shows the static work mark in place of the tone dot', () => {
    render(<StatusChip workStatus="Working">Working</StatusChip>);
    const chip = screen.getByText('Working');
    const mark = chip.querySelector('[data-kind="working"]');
    expect(mark?.getAttribute('data-animate')).toBe('false');
    expect(mark?.getAttribute('aria-hidden')).toBe('true');
    expect(chip.querySelector('.status-pill__dot')).toBeNull();
  });

  test('running swaps the dot for a ring and a className joins the chip', () => {
    render(
      <StatusChip tone="active" running className="row__state">
        Working
      </StatusChip>,
    );
    expect(screen.getByText('Working').className).toBe(
      'status-pill status-pill--active status-pill--running row__state',
    );
  });

  test('without a tone, the words choose it as the kit badge did', () => {
    render(
      <>
        <StatusChip>Failed</StatusChip>
        <StatusChip>Connected</StatusChip>
        <StatusChip>{3}</StatusChip>
      </>,
    );
    expect(screen.getByText('Failed').className).toContain('--negative');
    expect(screen.getByText('Connected').className).toContain('--positive');
    expect(screen.getByText('3').className).toContain('--neutral');
  });
});

describe('Tag and Count', () => {
  test('a Tag carries no tone and takes a className', () => {
    render(<Tag className="row__scope">This device</Tag>);
    expect(screen.getByText('This device').className).toBe('tag row__scope');
  });

  test('a Count is a pill, a quiet numeral or an attention pill', () => {
    render(
      <>
        <Count value={3} className="nav__count" />
        <Count value="9+" attention />
        <Count value={12} quiet className="row__count" />
        <Count value={4} quiet attention aria-hidden />
      </>,
    );
    expect(screen.getByText('3').className).toBe('count-pill nav__count');
    expect(screen.getByText('9+').className).toBe(
      'count-pill count-pill--attention',
    );
    expect(screen.getByText('12').className).toBe(
      'count-pill count-pill--quiet row__count',
    );
    // Attention wins: a count that needs the person is never the faint look.
    expect(screen.getByText('4').className).toBe(
      'count-pill count-pill--attention',
    );
    expect(screen.getByText('4').getAttribute('aria-hidden')).toBe('true');
  });
});
