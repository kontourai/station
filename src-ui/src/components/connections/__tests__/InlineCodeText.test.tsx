/**
 * @vitest-environment jsdom
 */
import { render } from '@testing-library/react';
import { expect, test } from 'vitest';
import { ConnectionReadinessNotice } from '../ConnectionReadinessNotice';
import { InlineCodeText } from '../InlineCodeText';

test('a paired run of backticks is code, with no backtick left on screen', () => {
  const { container } = render(
    <p>
      <InlineCodeText text="Install the Claude CLI and ensure `claude` is on PATH." />
    </p>,
  );
  const code = container.querySelectorAll('code');
  expect(code).toHaveLength(1);
  expect(code[0]?.textContent).toBe('claude');
  expect(container.textContent).toBe(
    'Install the Claude CLI and ensure claude is on PATH.',
  );
  expect(container.textContent).not.toContain('`');
});

test('two runs are two code elements', () => {
  const { container } = render(
    <InlineCodeText text="Run `npm i` then `claude`." />,
  );
  expect(
    Array.from(container.querySelectorAll('code')).map((c) => c.textContent),
  ).toEqual(['npm i', 'claude']);
});

test('a single unpaired backtick, or none, is plain text', () => {
  const stray = render(<InlineCodeText text="Use the ` key on PATH." />);
  expect(stray.container.querySelector('code')).toBeNull();
  expect(stray.container.textContent).toBe('Use the ` key on PATH.');
  const none = render(<InlineCodeText text="Nothing to set in code." />);
  expect(none.container.querySelector('code')).toBeNull();
  expect(none.container.textContent).toBe('Nothing to set in code.');
});

test("the setup callout prints the server's install steps with the command as code", () => {
  // The exact shape the server writes for a missing Claude CLI.
  const { container } = render(
    <ConnectionReadinessNotice
      variant="callout"
      failing
      readiness="Setup required"
      detail="Required to launch the Claude Code engine."
      kind="agent"
      devicePresentation={undefined}
      prerequisites={[
        {
          id: 'claude-cli',
          name: 'Claude Code CLI',
          description: 'Required to launch the Claude Code engine.',
          status: 'missing',
          category: 'required',
          installGuide: {
            steps: ['Install the Claude CLI and ensure `claude` is on PATH.'],
          },
        },
      ]}
    />,
  );
  const step = container.querySelector('.provider-detail__notice-steps li');
  expect(step?.querySelector('code')?.textContent).toBe('claude');
  expect(step?.textContent).not.toContain('`');
});
