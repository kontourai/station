/**
 * @vitest-environment jsdom
 *
 * The shared pieces the Providers page is built from: a linked row, a group,
 * a tag and a link, rendered as the page renders them.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const navigate = vi.fn();
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate }),
}));

import { InlineLink } from '../components/InlineLink';
import { PageGroup, PageGroupList } from '../components/PageGroup';
import { PageRow } from '../components/PageRow';
import { Tag } from '../components/Tag';

beforeEach(() => navigate.mockReset());

describe('PageRow with a link', () => {
  test('the title is the link, and a plain click opens it in place', () => {
    render(
      <PageRow to="/customize/providers/zai" title="Z.AI" status="Ready" />,
    );
    const link = screen.getByRole('link', { name: 'Z.AI' });
    expect(link.getAttribute('href')).toBe('/customize/providers/zai');
    expect(link.className).toContain('page-row__link');
    fireEvent.click(link);
    expect(navigate).toHaveBeenCalledWith('/customize/providers/zai');
  });

  test('a modified click is left to the browser', () => {
    render(<PageRow to="/x" title="X" />);
    fireEvent.click(screen.getByRole('link', { name: 'X' }), { metaKey: true });
    expect(navigate).not.toHaveBeenCalled();
  });

  test('a chevron shows only on a linked row with no control', () => {
    const { container, rerender } = render(<PageRow to="/x" title="X" />);
    expect(container.querySelector('.page-row__chevron')).not.toBeNull();
    rerender(
      <PageRow
        to="/x"
        title="X"
        control={<button type="button">Fix</button>}
      />,
    );
    expect(container.querySelector('.page-row__chevron')).toBeNull();
    rerender(<PageRow title="X" status="Ready" />);
    expect(container.querySelector('.page-row__chevron')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  test('a row without a link renders as it always did', () => {
    const { container } = render(
      <PageRow
        label="Default model"
        description="Used for chats."
        status="Ready"
      />,
    );
    expect(container.querySelector('.page-row--linked')).toBeNull();
    expect(container.querySelector('.page-row__label--rich')).toBeNull();
    expect(screen.getByText('Default model')).toBeTruthy();
  });

  test('an icon and a tag stay on the title line', () => {
    const { container } = render(
      <PageRow
        to="/x"
        title="Ollama"
        icon={<span data-testid="icon" />}
        tag={<Tag>Local</Tag>}
      />,
    );
    const label = container.querySelector('.page-row__label') as HTMLElement;
    expect(label.className).toContain('page-row__label--rich');
    expect(label.querySelector('[data-testid="icon"]')).not.toBeNull();
    expect(label.textContent).toContain('Local');
  });
});

describe('PageGroup', () => {
  test('names the section by its heading, with the description inline', () => {
    render(
      <PageGroup
        label="Subscriptions"
        description="Signed in through an engine."
      >
        <PageGroupList>
          <p>row</p>
        </PageGroupList>
      </PageGroup>,
    );
    const group = screen.getByRole('region', { name: /^Subscriptions/ });
    const heading = screen.getByRole('heading', { name: /^Subscriptions/ });
    expect(heading.textContent).toContain('Signed in through an engine.');
    expect(group.querySelector('.page-group__list')?.contains(heading)).toBe(
      false,
    );
  });
});

describe('InlineLink', () => {
  test('owns its look, and adds a placement class after it', () => {
    render(
      <>
        <InlineLink to="/a">A</InlineLink>
        <InlineLink to="/b" className="extra">
          B
        </InlineLink>
      </>,
    );
    expect(screen.getByRole('link', { name: 'A' }).className).toBe(
      'inline-link',
    );
    expect(screen.getByRole('link', { name: 'B' }).className).toBe(
      'inline-link extra',
    );
  });
});
