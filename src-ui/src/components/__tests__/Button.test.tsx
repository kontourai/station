/** @vitest-environment jsdom */

import { render, screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { Button } from '../Button';

const classes = (name: string) =>
  screen.getByRole('button', { name }).className.split(' ');

describe('Button', () => {
  test('has four variants and two sizes, and the default is secondary', () => {
    render(
      <>
        <Button>Default</Button>
        <Button variant="primary">Save</Button>
        <Button variant="ghost" size="sm">
          Cancel
        </Button>
        <Button variant="danger">Remove</Button>
        <Button variant="ghost" tone="link">
          Edit
        </Button>
      </>,
    );
    expect(classes('Default')).toEqual(['button', 'button--secondary']);
    expect(classes('Save')).toEqual(['button', 'button--primary']);
    expect(classes('Cancel')).toEqual([
      'button',
      'button--ghost',
      'button--small',
    ]);
    expect(classes('Remove')).toEqual(['button', 'button--danger']);
    // A link is a ghost button whose words take the link colour.
    expect(classes('Edit')).toEqual([
      'button',
      'button--ghost',
      'button--link',
    ]);
  });

  test('the retired variants and size still render, as what replaced them', () => {
    render(
      <>
        <Button variant="link">Open</Button>
        <Button variant="danger-outline">Delete</Button>
        <Button variant="success">Done</Button>
        <Button size="lg">Big</Button>
      </>,
    );
    expect(classes('Open')).toEqual([
      'button',
      'button--ghost',
      'button--link',
    ]);
    expect(classes('Delete')).toEqual(['button', 'button--danger']);
    expect(classes('Done')).toEqual(['button', 'button--secondary']);
    expect(classes('Big')).toEqual(['button', 'button--secondary']);
  });

  test('pending keeps the name, shows the spinner and refuses a press', () => {
    render(
      <Button pending pendingLabel="Saving…">
        Save
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Saving…' });
    expect(button).toHaveProperty('disabled', true);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.querySelector('.button__spinner')).not.toBeNull();
  });
});
