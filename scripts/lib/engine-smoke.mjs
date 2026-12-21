import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { query } from '@anthropic-ai/claude-agent-sdk';
import {
  nativeMessagesTextStream,
  nativeResponsesStream,
  nativeToolCallStream,
} from './native-provider-stream-fixture.ts';
import {
  executeOwnedCommand,
  terminateSuiteExecution,
  waitForSuiteSettlement,
} from './owned-process.mjs';

const prompt = 'station-compatibility-first';
const resume = 'station-compatibility-resume';
const cancel = 'station-compatibility-cancel';
const call = 'call_station_probe';
const command = 'touch station-probe';
const ack = 'station-probe-denied';
const restored = 'station-probe-restored';

// Only advance after the engine returns the tool refusal, then carries the
// prior response into a resumed turn. Hold the last response for interrupt.
export function modelReply(engine, body, state) {
  const claude = engine === 'claude';
  const input = claude ? body.messages : body.input;

  const last = JSON.stringify(input.at(-1));
  const text = (value) =>
    claude
      ? nativeMessagesTextStream(body.model, value, {
          input_tokens: 1,
          output_tokens: 1,
        })
      : nativeResponsesStream(
          body.model,
          {
            id: 'msg_probe',
            type: 'message',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: value, annotations: [] }],
          },
          `resp_${value}`,
        );
  if (last.includes(cancel)) {
    assert.equal(state.stage, 'cancel');
    state.waiting.resolve();
    return null;
  }
  if (last.includes(resume)) {
    assert.equal(state.stage, 'resume');
    assert.ok(
      input.some(
        (item) =>
          item.role === 'assistant' &&
          Array.isArray(item.content) &&
          item.content.some((block) => block.text === ack),
      ),
      'missing prior assistant response',
    );
    state.stage = 'cancel';
    return text(restored);
  }
  if (state.stage === 'denial') {
    const result = claude
      ? input.at(-1).content.find((item) => item.tool_use_id === call)
      : input.find(
          (item) =>
            item.type === 'function_call_output' && item.call_id === call,
        );
    assert.ok(state.declined && result);
    if (claude) {
      assert.equal(result.is_error, true);
      assert.match(result.content, /denied by probe/);
    } else assert.match(result.output, /reject|denied|declined/i);
    state.stage = 'resume';
    return text(ack);
  }
  assert.equal(state.stage, 'tool');
  assert.ok(last.includes(prompt));
  const tool = body.tools.find((item) =>
    claude
      ? item.name === 'Bash'
      : ['exec_command', 'shell_command'].includes(item.name),
  );
  assert.ok(tool, 'missing shell tool');
  state.stage = 'denial';
  const args = claude
    ? { command }
    : {
        [tool.name === 'exec_command' ? 'cmd' : 'command']: command,
        sandbox_permissions: 'require_escalated',
        justification: 'Station denial probe',
      };
  return nativeToolCallStream(engine, body.model, call, tool.name, args);
}

async function claudeTurns(binary, env, state, signal) {
  let session;
  for (const message of [prompt, resume, cancel]) {
    const run = query({
      prompt: message,
      options: {
        cwd: env.HOME,
        env,
        pathToClaudeCodeExecutable: binary,
        model: 'claude-sonnet-4-5',
        tools: ['Bash'],
        settingSources: [],
        resume: session,
        canUseTool: async (tool, input) => {
          state.declined = tool === 'Bash' && input.command === command;
          return { behavior: 'deny', message: 'denied by probe' };
        },
      },
    });
    const close = () => run.close();
    signal.addEventListener('abort', close, { once: true });
    try {
      const result = (async () => {
        for await (const event of run) {
          if (event.type === 'result') return event;
        }
        throw new Error('missing Claude result');
      })();
      if (message === cancel) {
        await Promise.race([
          state.waiting.promise,
          result.then(() => {
            throw new Error('premature completion');
          }),
        ]);
        const interrupted = await run.interrupt();
        assert.ok(
          Array.isArray(interrupted?.still_queued),
          'missing Claude interrupt acknowledgement',
        );
        const stopped = await result;
        assert.equal(stopped.subtype, 'error_during_execution');
        assert.equal(stopped.session_id, session);
      } else {
        const answer = await result;
        assert.equal(answer.is_error, false);
        assert.equal(answer.result, message === prompt ? ack : restored);
        assert.ok(answer.session_id);
        if (session) assert.equal(answer.session_id, session);
        session = answer.session_id;
      }
    } finally {
      signal.removeEventListener('abort', close);
      close();
    }
  }
}

async function codexTurns(binary, env, state, signal) {
  const execution = executeOwnedCommand(
    binary,
    [
      'app-server',
      '-c',
      'model_provider="fixture"',
      '-c',
      'model_providers.fixture={name="fixture",wire_api="responses",env_key="STUB_KEY",base_url="' +
        env.ANTHROPIC_BASE_URL +
        '/v1"}',
    ],
    undefined,
    'codex smoke',
    { cwd: env.HOME, env, stdio: 'pipe' },
  );
  const child = execution.child;
  child.stderr.resume();

  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const lines = createInterface({ input: child.stdout });
  child.stdin.on('error', () => lines.close());
  const events = lines[Symbol.asyncIterator]();
  let id = 0;
  async function until(match) {
    for (;;) {
      const { done, value } = await events.next();
      assert.ok(!done, 'Codex ended early');
      const event = JSON.parse(value);
      if (event.method && event.id !== undefined) {
        assert.equal(event.method, 'item/commandExecution/requestApproval');
        assert.equal(state.stage, 'denial');
        state.declined = true;
        send({ id: event.id, result: { decision: 'decline' } });
      } else if (match(event)) return event;
    }
  }
  async function request(method, params) {
    send({ method, params, id: ++id });
    const reply = await until((event) => event.id === id);
    assert.ok(!reply.error, method);
    return reply.result;
  }
  const close = () => lines.close();
  signal.addEventListener('abort', close, { once: true });
  try {
    await request('initialize', {
      clientInfo: { name: 'station-smoke', version: '1' },
    });
    send({ method: 'initialized' });
    const config = {
      cwd: env.HOME,
      approvalPolicy: 'on-request',
      sandbox: 'read-only',
      model: 'gpt-5.4',
    };
    const {
      thread: { id: threadId },
    } = await request('thread/start', config);
    for (const message of [prompt, resume, cancel]) {
      if (message === resume) {
        await request('thread/unsubscribe', { threadId });
        const reopened = await request('thread/resume', {
          ...config,
          threadId,
        });
        assert.equal(reopened.thread.id, threadId);
      }
      const { turn } = await request('turn/start', {
        threadId,
        input: [{ type: 'text', text: message }],
      });
      if (message === cancel) {
        await Promise.race([
          state.waiting.promise,
          execution.completion.then(() => {
            throw new Error('Codex ended before interrupt');
          }),
        ]);
        await request('turn/interrupt', { threadId, turnId: turn.id });
      }
      let answer;
      const completed = await until(({ method, params }) => {
        if (method === 'item/completed' && params.item.type === 'agentMessage')
          answer = params.item.text;
        return method === 'turn/completed' && params.turn.id === turn.id;
      });
      assert.equal(
        completed.params.turn.status,
        message === cancel ? 'interrupted' : 'completed',
      );
      if (message !== cancel)
        assert.equal(answer, message === prompt ? ack : restored);
    }
  } finally {
    signal.removeEventListener('abort', close);
    close();
    child.stdin.end();
    const outcome = await terminateSuiteExecution(execution, {
      waitForSuiteSettlement,
      terminationGraceMs: 2000,
      terminationForceMs: 2000,
    });
    assert.ok(outcome.settled, 'Codex still running');
  }
}

export async function smokeEngine(engine, binary) {
  assert.ok(['claude', 'codex'].includes(engine));
  const state = {
    stage: 'tool',
    waiting: Promise.withResolvers(),
    declined: false,
  };
  const failed = Promise.withResolvers();
  const server = createServer(async (req, res) => {
    try {
      if (
        req.method !== 'POST' ||
        req.url.split('?')[0] !==
          (engine === 'claude' ? '/v1/messages' : '/v1/responses')
      ) {
        res.writeHead(404).end();
        return;
      }
      let payload = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        payload += chunk;
        assert.ok(payload.length < 4 * 1024 * 1024);
      }
      const body = JSON.parse(payload);
      const stream = modelReply(engine, body, state);
      // Claude Code requires event names on the SDK text stream.
      if (stream) {
        const wire = await stream.text();
        res
          .writeHead(200, { 'content-type': 'text/event-stream' })
          .end(
            wire.startsWith('data:')
              ? wire.replace(
                  /^data: (.+)$/gm,
                  (line, data) => `event: ${JSON.parse(data).type}\n${line}`,
                )
              : wire,
          );
      }
    } catch (error) {
      failed.reject(error);
      res.writeHead(400).end();
    }
  });
  const home = await mkdtemp(join(tmpdir(), 'station-engine-'));
  const controller = new AbortController();
  const timeout = setTimeout(
    () => failed.reject(new Error('engine deadline')),
    60000,
  );
  try {
    await new Promise((resolve, reject) =>
      server.once('error', reject).listen(0, '127.0.0.1', resolve),
    );
    const env = {
      HOME: home,
      TMPDIR: home,
      PATH: '/usr/bin:/bin',
      CODEX_HOME: home,
      CLAUDE_CONFIG_DIR: home,
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`,
      ANTHROPIC_API_KEY: 'fixture',
      STUB_KEY: 'fixture',
      DISABLE_AUTOUPDATER: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_TELEMETRY: '1',
      DISABLE_ERROR_REPORTING: '1',
    };
    const run = engine === 'claude' ? claudeTurns : codexTurns;
    const running = run(binary, env, state, controller.signal);
    try {
      await Promise.race([running, failed.promise]);
      assert.equal(state.stage, 'cancel');
      assert.ok(
        !(await readdir(home)).includes('station-probe'),
        'denied tool executed',
      );
    } finally {
      controller.abort();
      state.waiting.resolve();
      // Settle cleanup without replacing the original failure or timeout.
      await Promise.allSettled([running]);
    }
  } catch (error) {
    throw new Error(`${engine} failed at ${state.stage}`, { cause: error });
  } finally {
    clearTimeout(timeout);
    server.close();
    server.closeAllConnections();
    await rm(home, { force: true, recursive: true });
  }
}
