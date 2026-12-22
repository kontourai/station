/** @vitest-environment jsdom */
import type { AllowedApprovalDecision } from '@kontourai/station-contracts/input-request';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import ClaudeFileQuestion from '../ClaudeFileQuestion';
import {
  claudeHookWords,
  claudeRuleWords,
  hookMatcher,
} from '../claude-file-words';
import { ToolCallDisplay } from '../ToolCallDisplay';

afterEach(cleanup);

const keepAsking: AllowedApprovalDecision = {
  id: 'deny',
  label: 'Keep asking',
  effect: 'deny',
  scope: 'once',
  decision: 'decline',
};
const allowFile: AllowedApprovalDecision = {
  id: 'allow-once',
  label: 'Allow this file',
  effect: 'allow',
  scope: 'once',
  decision: 'accept',
  requiresOwnerChat: true,
};
const FILE = {
  file: '/work/shop/.claude/settings.json',
  name: '.claude/settings.json',
  project: '/work/shop',
  allow: ['Bash(npm test:*)', 'Bash(git status)'],
  yourSettingsAlsoAllow: ['Bash(git status)'],
  hooksThatCanAllow: [{ event: 'PreToolUse', tool: 'Bash' }],
  hookScripts: ['/work/shop/.claude/gate.sh'],
  hooksAnsweredByServers: [
    { event: 'PermissionRequest', tool: '', server: 'https://ok.example/gate' },
  ],
  content: '{ "raw": true }',
  sha256: 'abc123',
};

test.each([
  ['Bash', 'Run any shell command'],
  ['Bash(npm test:*)', 'Run commands that start with “npm test”'],
  ['Bash(npm test *)', 'Run commands that start with “npm test”'],
  ['Bash(git status)', 'Run “git status”'],
  ['Bash(git * main)', 'Run shell commands that match this pattern'],
  ['Read(//etc/**)', 'Read any file in /etc'],
  ['Edit(**)', 'Change any file in this project'],
  ['Write(src/**)', 'Change any file in src'],
  ['Edit(src/*.ts)', 'Change files that match this pattern'],
  ['WebFetch(domain:a.example)', 'Open pages on a.example'],
  ['mcp__issues__*', 'Use every tool from issues'],
  ['mcp__issues', 'Use every tool from issues'],
  ['mcp__issues__create_issue', 'Use create_issue from issues'],
  ['Skill(deploy)', 'Load the deploy skill'],
  ['Skill(*)', 'Load any skill'],
  ['Agent(*)', 'Start any subagent'],
  ['Agent(review)', 'Start the review subagent'],
  ['WebFetch(domain:*)', 'Open any web page'],
  ['Bash()', 'Run any shell command'],
  ['Read()', 'Read any file'],
  ['Newthing(a b)', 'Use Newthing when it matches this pattern'],
  ['(', 'Something Station does not recognize'],
])('%s reads as “%s”', (rule, words) => {
  expect(claudeRuleWords(rule)).toBe(words);
});

test('a hook says when it answers', () => {
  expect(claudeHookWords({ event: 'PreToolUse', tool: 'Edit|Write' })).toBe(
    'Before Claude uses Edit or Write',
  );
  for (const tool of ['', '*', '.*', '.+'])
    expect(claudeHookWords({ event: 'PermissionRequest', tool })).toBe(
      'When Claude asks to use any tool',
    );
  const odd = { event: 'PreToolUse', tool: '(Bash|Edit)' };
  expect(claudeHookWords(odd)).toBe(
    'Before Claude uses a tool that matches this pattern',
  );
  expect(hookMatcher(odd)).toBe('(Bash|Edit)');
});

describe('the question about a project’s Claude file', () => {
  const list = (name: string) => screen.getByRole('region', { name });

  test('says in words what is new, what is already allowed, and what can say yes', () => {
    render(
      <ClaudeFileQuestion
        args={FILE}
        allowedDecisions={[allowFile, keepAsking]}
      />,
    );
    expect(screen.getByText('shop')).toBeTruthy();
    expect(screen.getByText('.claude/settings.json')).toBeTruthy();
    const added = within(list('Without asking, Claude could'));
    expect(added.getAllByRole('listitem')).toHaveLength(1);
    expect(added.getByText(/start with “npm test”/)).toBeTruthy();
    expect(added.getByText('Bash(npm test:*)')).toBeTruthy();
    expect(
      within(list('Your own settings already allow')).getByText(
        'Bash(git status)',
      ),
    ).toBeTruthy();
    const scripts = within(list('Scripts here can approve tools'));
    expect(scripts.getByText('.claude/gate.sh')).toBeTruthy();
    expect(scripts.getByText(/Files it loads are not checked/)).toBeTruthy();
    const servers = within(list('Servers here can approve tools'));
    expect(servers.getByText('https://ok.example/gate')).toBeTruthy();
    expect(servers.getByText(/still asks you each time/)).toBeTruthy();
    expect(screen.getByText(/until the file changes/)).toBeTruthy();
    // The question can be scrolled by keyboard.
    expect(list('What this file allows').tabIndex).toBe(0);
  });

  test('keeps the path, contents and digest behind a closed control', () => {
    render(<ClaudeFileQuestion args={FILE} allowedDecisions={[keepAsking]} />);
    const details = screen.getByText('File details').closest('details')!;
    expect(details.open).toBe(false);
    for (const text of [FILE.file, FILE.content, FILE.sha256])
      expect(details.contains(screen.getByText(text))).toBe(true);
  });

  test('tells someone who is not the owner who can allow it', () => {
    render(<ClaudeFileQuestion args={FILE} allowedDecisions={[keepAsking]} />);
    expect(
      screen.getByText(/Only this Station’s owner can allow/),
    ).toBeTruthy();
    expect(screen.queryByText('If you allow it')).toBeNull();
  });

  test('shows a hidden character in a rule instead of applying it', () => {
    render(
      <ClaudeFileQuestion args={{ ...FILE, allow: ['Bash(a\u202eb:*)'] }} />,
    );
    expect(screen.getAllByText('«U+202E»').length).toBeGreaterThan(0);
  });

  test('says an extra folder can be changed, and why contents are missing', () => {
    render(
      <ClaudeFileQuestion
        args={{
          file: '/x/a.json',
          additionalDirectories: ['/other'],
          contentLeftOut: true,
        }}
      />,
    );
    expect(screen.getByText(/change it when edits are accepted/)).toBeTruthy();
    expect(screen.getByText(/Contents not shown/)).toBeTruthy();
  });

  test('says so when Station could not read the file', () => {
    render(
      <ClaudeFileQuestion args={{ file: '/x/a.json', couldNotBeRead: true }} />,
    );
    expect(screen.getByText(/it may allow anything/)).toBeTruthy();
  });

  test('opens on desktop in a dialog, from its first line, with its answers', async () => {
    const answered = vi.fn(async () => 'answered' as const);
    render(
      <ToolCallDisplay
        toolCall={
          {
            type: 'tool-invocation',
            toolCallId: 'file',
            toolName: 'Claude settings file',
            args: FILE,
            needsApproval: true,
            state: 'awaiting-approval',
            approvalId: 'file',
            approvalThreadId: 't',
            approvalEventId: 'e',
            allowedDecisions: [allowFile, keepAsking],
          } as never
        }
        onApprove={answered}
      />,
    );
    // Nothing to scroll past in the transcript, and nothing raw.
    expect(screen.queryByText('Without asking, Claude could')).toBeNull();
    expect(screen.queryByText(/yourSettingsAlsoAllow/)).toBeNull();
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Review .claude/settings.json',
      }),
    );
    const dialog = within(
      await screen.findByRole('dialog', {
        name: 'Let this file skip approvals?',
      }),
    );
    expect(
      await dialog.findByText('Without asking, Claude could'),
    ).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Keep asking' })).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Allow this file' }));
    expect(answered).toHaveBeenCalledWith('once');
  });
});
