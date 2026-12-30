import assert from 'node:assert/strict';

/**
 * Stands in for the provider of a repair: the real command line in the real
 * container talks to the real broker, and only this last step is pretended.
 * No model runs and no key exists.
 */
export const PRETEND_MODEL = 'station-repair-fixture';

function responseEvents(item, sequence) {
  const response = {
    id: `resp_qualification_${sequence}`,
    object: 'response',
    status: 'completed',
    model: PRETEND_MODEL,
    output: [item],
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      total_tokens: 2,
      input_tokens_details: { cached_tokens: 0 },
    },
  };
  return [
    {
      type: 'response.created',
      response: { ...response, status: 'in_progress', output: [] },
    },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: {
        ...item,
        arguments: item.arguments === undefined ? undefined : '',
      },
    },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response },
  ]
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('');
}

/**
 * A `fetch` that has the worker run one `shell` command and then finish.
 * `onRequest` is told each request's number first and may hold it for good.
 */
export function pretendProvider({ credential, shell, say, onRequest }) {
  let forwarded = 0;
  return async (url, request) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    assert.equal(request.headers.authorization, `Bearer ${credential}`);
    const body = JSON.parse(request.body);
    assert.equal(JSON.stringify(body).includes(credential), false);
    forwarded += 1;
    await onRequest?.(forwarded, request.signal);
    if (forwarded === 1) {
      const tool = body.tools?.find(
        (candidate) =>
          candidate.type === 'function' &&
          ['exec_command', 'shell_command', 'shell'].includes(candidate.name),
      );
      assert.ok(tool, 'The real CLI must offer a known shell tool');
      const args =
        tool.name === 'exec_command'
          ? { cmd: shell, max_output_tokens: 256 }
          : tool.name === 'shell_command'
            ? { command: shell }
            : { command: ['sh', '-c', shell] };
      return answer(forwarded, {
        type: 'function_call',
        id: 'fc_qualification',
        call_id: 'call_qualification',
        name: tool.name,
        arguments: JSON.stringify(args),
      });
    }
    assert.equal(
      forwarded,
      2,
      'The fixture permits one command and one final response',
    );
    assert.ok(
      body.input.some((entry) => entry.type === 'function_call_output'),
      'Completion must follow a real tool result',
    );
    return answer(forwarded, {
      type: 'message',
      id: 'msg_qualification',
      status: 'completed',
      role: 'assistant',
      content: [{ type: 'output_text', text: say, annotations: [] }],
    });
  };
}

const answer = (sequence, item) =>
  new Response(responseEvents(item, sequence), {
    headers: { 'content-type': 'text/event-stream' },
  });
