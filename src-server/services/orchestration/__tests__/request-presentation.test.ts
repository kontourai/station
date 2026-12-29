import { isInputRequestEvent } from '@kontourai/station-shared/input-request';
import { describe, expect, test } from 'vitest';
import {
  type PresentableOpenRequest,
  presentOpenRequest,
  presentQuestion,
} from '../request-presentation.js';

const form = (requester: string, message: string) => ({
  schema: 'station.input-request/v1',
  source: 'harness:cursor',
  requester,
  message,
  body: {
    kind: 'form',
    fields: [
      {
        name: 'review',
        kind: 'choice',
        title: 'Approve the plan?',
        required: true,
        options: [
          { value: 'approve', label: 'Approve' },
          { value: 'reject', label: 'Reject' },
        ],
      },
    ],
  },
});

describe('presentOpenRequest for an engine form', () => {
  test('a plan review keeps its own wording, not "asked questions"', () => {
    expect(
      presentOpenRequest({
        requestType: 'approval',
        title: 'Lab Engine wants you to review a plan: Storage on SQLite',
        payload: {
          toolName: 'cursor/create_plan',
          inputRequest: form('Lab Engine', 'Storage on SQLite'),
        },
      }),
    ).toEqual({
      title: 'Lab Engine wants you to review a plan: Storage on SQLite',
    });
  });

  const ask = (message: string, ...questions: string[]) =>
    presentOpenRequest({
      requestType: 'approval',
      title: message,
      payload: {
        toolName: 'elicitation/create',
        inputRequest: {
          ...form('Lab Engine', message),
          body: {
            kind: 'form',
            fields: questions.map((title, i) => ({
              kind: 'string',
              name: String(i),
              title,
              required: true,
            })),
          },
        },
      },
    });

  test('the Inbox and the open request show the question only once', () => {
    expect(ask('Where should we meet?', 'Where should we meet?')).toEqual({
      title: 'Where should we meet?',
    });
  });

  test('several questions lead with the first and count the rest', () => {
    expect(
      ask('The agent has questions for you', 'Where?', 'When?', 'Who?'),
    ).toEqual({
      title: 'Where? and 2 more',
    });
  });

  test('an explanation stays under the question', () => {
    expect(ask('The east path is closed.', 'Where should we meet?')).toEqual({
      title: 'Where should we meet?',
      body: 'The east path is closed.',
    });
  });
});

describe('presentQuestion', () => {
  const question = (prompt: string, header: string) => ({
    name: header,
    header,
    title: prompt,
    kind: 'choice',
    required: true,
    options: [
      { value: 'a', label: 'North gate' },
      { value: 'b', label: 'South gate' },
    ],
  });
  const asked = (
    fields: unknown[],
    title = '',
    toolName = 'question',
  ): PresentableOpenRequest => ({
    requestType: 'approval',
    title,
    payload: {
      toolName,
      inputRequest: {
        schema: 'station.input-request/v1',
        source: 'harness:opencode',
        requester: 'OpenCode',
        message: 'The agent has questions for you',
        body: { kind: 'form', fields },
      },
    },
  });
  const where = 'Which meeting point should I include?';

  test('an entry is titled with the question, and says nothing twice', () => {
    expect(
      presentQuestion(asked([question(where, 'Meeting point')], where)),
    ).toEqual({ asksQuestion: true, title: where });
    // Without a title of its own the request is named by its first question.
    expect(presentQuestion(asked([question(where, 'Meeting point')]))).toEqual({
      asksQuestion: true,
      title: where,
    });
  });

  test('more questions are counted', () => {
    const more = question('Which day?', 'Day');
    const first = question(where, 'Meeting point');
    expect(presentQuestion(asked([first, more], where))?.body).toBe(
      'And one more question',
    );
    expect(
      presentQuestion(asked([first, more, question('Who?', 'Guide')], where))
        ?.body,
    ).toBe('And 2 more questions');
  });

  test('a link to open is a question, as it is in the chat', () => {
    const link = {
      requestType: 'approval' as const,
      title: 'Lab Engine asks you to sign in to Maps',
      payload: {
        toolName: 'elicitation/create',
        inputRequest: {
          schema: 'station.input-request/v1',
          source: 'harness:lab',
          requester: 'Lab Engine',
          message: 'Sign in to Maps',
          body: {
            kind: 'url',
            url: 'https://maps.example/sign-in',
            purpose: 'mcp-sign-in',
          },
        },
      },
    };
    expect(isInputRequestEvent(link)).toBe(true);
    expect(presentQuestion(link)).toEqual({
      asksQuestion: true,
      title: 'Lab Engine asks you to sign in to Maps',
    });
  });

  test('a plan to accept is none, though it brings a form', () => {
    const plan = asked(
      [question(where, 'Plan')],
      'Review the plan',
      'ExitPlanMode',
    );
    expect(isInputRequestEvent(plan)).toBe(false);
    expect(presentQuestion(plan)).toBeUndefined();
  });

  test('neither a plan to review nor a tool call is a question', () => {
    expect(
      presentQuestion({
        requestType: 'approval',
        title: 'Lab Engine wants you to review a plan: Storage on SQLite',
        payload: {
          toolName: 'cursor/create_plan',
          inputRequest: form('Lab Engine', 'Storage on SQLite'),
        },
      }),
    ).toBeUndefined();
    expect(
      presentQuestion({
        requestType: 'approval',
        title: 'Allow shell',
        payload: { toolName: 'shell', command: 'ls' },
      }),
    ).toBeUndefined();
  });
});

describe('presentOpenRequest for a tool approval', () => {
  test('an OpenCode ask says its command once', () => {
    expect(
      presentOpenRequest({
        requestType: 'approval',
        title: 'Allow shell',
        payload: {
          toolName: 'shell',
          rawInput: {
            action: 'shell',
            resources: ['git status'],
            command: 'git status',
          },
        },
      }),
    ).toEqual({
      title: 'Tool call awaiting approval: shell',
      body: 'git status',
    });
  });

  test('an OpenCode ask stored before its input carried the command does not repeat it', () => {
    const command = "node - <<'EOF'\nconsole.log(1)\nEOF";
    expect(
      presentOpenRequest({
        requestType: 'approval',
        title: 'Allow shell',
        description: `OpenCode asks to shell: ${command}`,
        payload: {
          toolName: 'shell',
          rawInput: { action: 'shell', resources: [command], command },
        },
      }).body,
    ).toBe("node - <<'EOF' ⏎ console.log(1) ⏎ EOF");
  });

  test('a description that says more than the preview is kept', () => {
    expect(
      presentOpenRequest({
        requestType: 'approval',
        title: 'Allow shell',
        description:
          'An OpenCode subagent asks to shell. Station could not allow this automatically: reply broke',
        payload: {
          toolName: 'shell',
          rawInput: { command: 'git status' },
        },
      }).body,
    ).toBe(
      'An OpenCode subagent asks to shell. Station could not allow this automatically: reply broke — git status',
    );
    expect(
      presentOpenRequest({
        requestType: 'approval',
        title: 'Allow shell',
        description: 'Runs: git status because the user asked: twice',
        payload: { toolName: 'shell', rawInput: { command: 'git status' } },
      }).body,
    ).toBe('Runs: git status because the user asked: twice — git status');
  });

  test('a title that is the literal command (Codex) is still shown', () => {
    expect(
      presentOpenRequest({
        requestType: 'approval',
        title: 'rm -rf build',
        payload: { toolName: 'Bash', toolInput: { command: 'rm -rf build' } },
      }),
    ).toEqual({
      title: 'Tool call awaiting approval: Bash',
      body: 'rm -rf build — rm -rf build',
    });
    expect(
      presentOpenRequest({
        requestType: 'approval',
        title: 'Allow writes to the deploy key',
        payload: { toolName: 'shell', rawInput: { command: 'ls' } },
      }).body,
    ).toBe('Allow writes to the deploy key — ls');
  });
});
