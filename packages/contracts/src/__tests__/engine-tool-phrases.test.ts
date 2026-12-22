import { describe, expect, test } from 'vitest';
import {
  ENGINE_ACTIVITY_ORDER,
  ENGINE_ACTIVITY_SUMMARY,
  engineToolPhrase,
  externalServerLabel,
  externalToolOf,
  externalToolPhrase,
  isEngineBuiltinTool,
  toolNamePhrase,
} from '../engine-tool-phrases.js';

describe('engineToolPhrase', () => {
  test('words the plan the same for Claude, Codex and OpenCode', () => {
    const claude = engineToolPhrase('TodoWrite', 'done', {
      args: {
        todos: [
          { content: 'a', status: 'completed' },
          { content: 'b', status: 'in_progress' },
          { content: 'c', status: 'pending' },
        ],
      },
    });
    const codex = engineToolPhrase('update_plan', 'done', {
      args: {
        plan: [
          { step: 'a', status: 'completed' },
          { step: 'b', status: 'in_progress' },
          { step: 'c', status: 'pending' },
        ],
      },
    });
    const opencode = engineToolPhrase('todowrite', 'done', {
      args: { todos: [{ status: 'completed' }, { status: 'x' }, {}] },
    });
    expect(claude).toEqual({
      text: 'Updated the plan · 1 of 3 done',
      activity: 'plan',
    });
    expect(codex).toEqual(claude);
    expect(opencode).toEqual(claude);
  });

  test('takes the verb form of the phase', () => {
    const args = { url: 'https://docs.anthropic.com/en/api?key=secret' };
    expect(engineToolPhrase('WebFetch', 'done', { args })?.text).toBe(
      'Fetched docs.anthropic.com',
    );
    expect(engineToolPhrase('WebFetch', 'running', { args })?.text).toBe(
      'Fetching docs.anthropic.com',
    );
    expect(engineToolPhrase('WebFetch', 'pending', { args })?.text).toBe(
      'Fetch docs.anthropic.com',
    );
  });

  test('never shows a URL path or query, which can carry tokens', () => {
    const text = engineToolPhrase('WebFetch', 'done', {
      args: { url: 'https://example.com/reset?token=abc123' },
    })?.text;
    expect(text).toBe('Fetched example.com');
  });

  test('words the built-ins whose names read as jargon', () => {
    expect(
      engineToolPhrase('ToolSearch', 'done', {
        args: { query: 'select:WebFetch,mcp__acme-docs__render_preview' },
      })?.text,
    ).toBe('Loaded tools WebFetch, render_preview');
    expect(
      engineToolPhrase('ToolSearch', 'done', { args: { query: 'slack' } })
        ?.text,
    ).toBe('Searched available tools for “slack”');
    expect(
      engineToolPhrase('Skill', 'done', { args: { skill: 'code-review' } })
        ?.text,
    ).toBe('Used skill “code-review”');
    expect(
      engineToolPhrase('WebSearch', 'running', {
        args: { query: 'vitest browser mode' },
      })?.text,
    ).toBe('Searching the web for “vitest browser mode”');
    expect(
      engineToolPhrase('AskUserQuestion', 'pending', {
        args: { questions: [{ question: 'Which port?' }] },
      })?.text,
    ).toBe('Ask “Which port?”');
    expect(
      engineToolPhrase('Agent', 'done', {
        args: { description: 'Explore T3 rendering' },
      })?.text,
    ).toBe('Started subagent “Explore T3 rendering”');
    expect(engineToolPhrase('image_generation', 'done')?.text).toBe(
      'Generated an image',
    );
    expect(engineToolPhrase('write_stdin', 'done')?.text).toBe(
      'Sent input to a running command',
    );
  });

  test("Claude Code's to-do tools read as to-dos, never as Station Tasks", () => {
    expect(
      engineToolPhrase('TaskCreate', 'done', {
        args: { subject: 'Write the tests', description: 'd' },
      }),
    ).toEqual({ text: 'Added “Write the tests”', activity: 'plan' });
    expect(
      engineToolPhrase('TaskUpdate', 'done', {
        args: { taskId: '3', status: 'completed', subject: 'Ship' },
      })?.text,
    ).toBe('Completed “Ship”');
    expect(
      engineToolPhrase('TaskUpdate', 'running', {
        args: { taskId: '3', status: 'in_progress' },
      })?.text,
    ).toBe('Starting a to-do');
    expect(engineToolPhrase('TaskList', 'done')?.text).toBe(
      'Checked the to-do list',
    );
  });

  test('cleans untrusted argument text before it is shown', () => {
    const text = engineToolPhrase('Skill', 'done', {
      args: { skill: '\u202Eevil\u202C\nsecond line' },
    })?.text;
    expect(text).toBe('Used skill “evil”');
    expect(
      engineToolPhrase('Skill', 'done', { args: { skill: 'x'.repeat(80) } })
        ?.text,
    ).toBe(`Used skill “${'x'.repeat(47)}…”`);
  });

  test('an http request is a fetch only when it reads', () => {
    const url = 'https://api.example.com/v1/users/42';
    expect(
      engineToolPhrase('http_request', 'done', { args: { url } })?.text,
    ).toBe('Fetched api.example.com');
    expect(
      engineToolPhrase('http_request', 'done', {
        args: { url, method: 'get' },
      })?.text,
    ).toBe('Fetched api.example.com');
    for (const method of ['DELETE', 'POST', 'put', 'PATCH']) {
      expect(
        engineToolPhrase('http_request', 'pending', { args: { url, method } }),
      ).toBeUndefined();
    }
  });

  test("OpenCode's code-mode execute is a script, never a shell command", () => {
    const code = 'const r = await search({ query: "todo" });\nreturn r;';
    expect(engineToolPhrase('execute', 'done', { args: { code } })).toEqual({
      text: 'Ran a script',
      activity: 'script',
    });
    expect(
      engineToolPhrase('execute', 'running', { args: { code } })?.text,
    ).toBe('Running a script');
    // Without code it is not the code-mode tool, and another server's
    // `execute` is that server's tool.
    expect(engineToolPhrase('execute', 'done', { args: {} })).toBeUndefined();
    expect(
      engineToolPhrase('execute', 'done', { args: { code: '  ' } }),
    ).toBeUndefined();
    expect(
      engineToolPhrase('execute', 'done', {
        args: { code },
        server: 'sandbox',
      }),
    ).toBeUndefined();
    expect(ENGINE_ACTIVITY_SUMMARY.script.done(2)).toBe('Ran 2 scripts');
    expect(ENGINE_ACTIVITY_SUMMARY.script.pending(1)).toBe('1 script');
  });

  test('claims only bare engine names, never another server\u2019s tool', () => {
    expect(isEngineBuiltinTool('Task')).toBe(true);
    expect(isEngineBuiltinTool('task', 'linear')).toBe(false);
    expect(isEngineBuiltinTool('mcp__linear__task')).toBe(false);
    expect(isEngineBuiltinTool('Read')).toBe(false);
    expect(isEngineBuiltinTool('Bash')).toBe(false);
    expect(engineToolPhrase('linear/task', 'done')).toBeUndefined();
  });

  test('every activity has a summary and a place in the order', () => {
    for (const activity of Object.keys(ENGINE_ACTIVITY_SUMMARY)) {
      expect(ENGINE_ACTIVITY_ORDER).toContain(activity);
    }
    expect(new Set(ENGINE_ACTIVITY_ORDER).size).toBe(
      ENGINE_ACTIVITY_ORDER.length,
    );
    expect(ENGINE_ACTIVITY_SUMMARY['web-fetch'].done(2)).toBe(
      'Fetched 2 pages',
    );
    expect(ENGINE_ACTIVITY_SUMMARY.plan.pending(1)).toBe('1 plan update');
  });
});

describe('externalToolOf', () => {
  test('reads every engine\u2019s spelling of another server\u2019s tool', () => {
    expect(externalToolOf('mcp__github__create_pull_request')).toEqual({
      server: 'github',
      tool: 'create_pull_request',
    });
    expect(externalToolOf('github/create_pull_request')).toEqual({
      server: 'github',
      tool: 'create_pull_request',
    });
    expect(externalToolOf('Tool: linear/list_issues')).toEqual({
      server: 'linear',
      tool: 'list_issues',
    });
    expect(externalToolOf('list_issues', 'linear')).toEqual({
      server: 'linear',
      tool: 'list_issues',
    });
  });

  test('never claims Station\u2019s own tools or a bare name with no server', () => {
    expect(externalToolOf('mcp__station-control__list_agents')).toBeUndefined();
    expect(externalToolOf('list_agents', 'station-control')).toBeUndefined();
    expect(externalToolOf('create_issue')).toBeUndefined();
    expect(externalToolOf('cd /tmp && ls')).toBeUndefined();
    // A bare directory path is not `server/tool`.
    expect(externalToolOf('src/components')).toBeUndefined();
    expect(externalToolOf('docs/guides')).toBeUndefined();
    expect(externalToolOf('github/listIssues')).toEqual({
      server: 'github',
      tool: 'listIssues',
    });
  });
});

describe('externalServerLabel', () => {
  test('names a server as a person would', () => {
    expect(externalServerLabel('github')).toBe('GitHub');
    expect(externalServerLabel('claude_ai_Linear')).toBe('Linear');
    expect(externalServerLabel('plugin_playwright_playwright')).toBe(
      'Playwright',
    );
    expect(externalServerLabel('google-drive')).toBe('Google Drive');
    expect(externalServerLabel('chrome-devtools')).toBe('Chrome DevTools');
  });
});

describe('externalToolPhrase', () => {
  const github = (tool: string) => ({ server: 'github', tool });

  test('turns the leading verb into the phase\u2019s form', () => {
    const args = { title: 'Fix tool labels', body: 'long text' };
    expect(
      externalToolPhrase(github('create_pull_request'), 'done', args),
    ).toBe('Created pull request · Fix tool labels');
    expect(
      externalToolPhrase(github('create_pull_request'), 'running', args),
    ).toBe('Creating pull request · Fix tool labels');
    expect(
      externalToolPhrase(github('create_pull_request'), 'pending', args),
    ).toBe('Create pull request · Fix tool labels');
  });

  test('a destructive tool never reads as done before it is', () => {
    expect(
      externalToolPhrase(github('delete_branch'), 'pending', { name: 'x' }),
    ).toBe('Delete branch · x');
  });

  test('skips a leading noun before the verb and keeps "Used" otherwise', () => {
    expect(
      externalToolPhrase(
        { server: 'playwright', tool: 'browser_navigate' },
        'done',
        { url: 'https://example.com/a' },
      ),
    ).toBe('Opened example.com');
    expect(
      externalToolPhrase(
        { server: 'playwright', tool: 'browser_snapshot' },
        'done',
      ),
    ).toBe('Used browser snapshot');
  });

  test("an unknown verb uses the engine's own display name when it sent one", () => {
    const tool = { server: 'claude_ai_Firecrawl', tool: 'firecrawl_map' };
    expect(externalToolPhrase(tool, 'done')).toBe('Used firecrawl map');
    expect(
      externalToolPhrase(tool, 'done', {}, { title: 'Firecrawl site map' }),
    ).toBe('Used Firecrawl site map');
    // A known verb keeps its own sentence.
    expect(
      externalToolPhrase(
        { server: 'github', tool: 'create_issue' },
        'done',
        {},
        { title: 'GitHub create issue' },
      ),
    ).toBe('Created issue');
  });

  test('names an issue by number and a search by its query', () => {
    expect(
      externalToolPhrase(github('get_issue'), 'done', { issue_number: 42 }),
    ).toBe('Read issue · #42');
    expect(
      externalToolPhrase({ server: 'linear', tool: 'searchIssues' }, 'done', {
        query: 'login bug',
      }),
    ).toBe('Searched issues · “login bug”');
  });
});

describe('toolNamePhrase', () => {
  test('words a tool known only by name', () => {
    expect(toolNamePhrase('TodoWrite', 'running')).toBe('Updating the plan');
    expect(toolNamePhrase('mcp__github__create_issue', 'running')).toBe(
      'Creating issue',
    );
    expect(toolNamePhrase('Bash', 'running')).toBeUndefined();
  });
});
