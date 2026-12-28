// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { StationPath } from '../components/StationPath';

test.each(['/work/billing', '/home/casey/code/trail'])(
  'in a sentence, %s stands alone, and whose it is behind the pointer',
  (path) => {
    render(
      <p>
        In <StationPath path={path} short />
      </p>,
    );
    expect(screen.queryByText('This Station')).toBeNull();
    expect(screen.getByTitle(`This Station: ${path}`)).toBeTruthy();
  },
);

test('on its own, a path says whose it is', () => {
  render(<StationPath path="/work/billing" stationName="Studio" />);
  expect(screen.getByText('Studio')).toBeTruthy();
});
