import { invokeAgent, useKnowledgeRecordQuery } from '@kontourai/station-sdk';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { responseFields } from './compile';
import { useMeetingPreferences } from './preferences';

async function ask(transcript: string, question: string) {
  // A model may paraphrase even when asked to quote verbatim. Resolve a
  // reference against this exact snapshot and display only original text.
  const lines = transcript.split(/\r?\n/).filter((line) => line.trim());
  const result = await invokeAgent(
    'compile',
    JSON.stringify({
      question,
      transcript: lines.map((text, index) => ({ sourceLine: index + 1, text })),
    }),
    {
      schema: {
        type: 'object',
        properties: {
          answer: { type: 'string' },
          sourceLine: { type: 'integer', minimum: 0, maximum: lines.length },
        },
        required: ['answer', 'sourceLine'],
        additionalProperties: false,
      },
    },
  );
  const response = responseFields(result?.response);
  if (
    !response ||
    typeof response !== 'object' ||
    !('answer' in response) ||
    typeof response.answer !== 'string' ||
    !('sourceLine' in response) ||
    typeof response.sourceLine !== 'number' ||
    !Number.isInteger(response.sourceLine)
  )
    throw new Error('The model returned an unreadable answer.');
  const quote = lines[response.sourceLine - 1];
  if (!quote || !response.answer.trim())
    throw new Error(
      'No matching quote found in the transcript. Try a more specific question.',
    );
  return { answer: response.answer, quote };
}

function QuestionForm({ transcript }: { transcript: string }) {
  const [question, setQuestion] = useState('');
  const query = useMutation({
    mutationFn: (text: string) => ask(transcript, text),
    retry: false,
  });
  return (
    <form
      className="mn-review"
      onSubmit={(e) => {
        e.preventDefault();
        if (question.trim() && !query.isPending) query.mutate(question.trim());
      }}
    >
      <label className="mn-field">
        Ask about this meeting
        <input
          className="mn-select"
          value={question}
          disabled={query.isPending}
          onChange={(e) => {
            setQuestion(e.target.value);
            query.reset();
          }}
        />
      </label>
      <small>
        The configured model receives this question and the full transcript.
      </small>
      <button
        className="button button--secondary"
        type="submit"
        disabled={!question.trim() || query.isPending}
      >
        {query.isPending ? 'Asking…' : 'Ask about transcript'}
      </button>
      {query.error && <p role="alert">{query.error.message}</p>}
      {query.data && (
        <div role="status">
          {query.data.answer}
          <blockquote>{query.data.quote}</blockquote>
          <small>
            Check the answer against this transcript line. The model chooses the
            line.
          </small>
        </div>
      )}
    </form>
  );
}

export function MeetingQuestions({
  rootId,
  recordId,
}: {
  rootId: string;
  recordId: string;
}) {
  const { assistant } = useMeetingPreferences();
  // The Library has already fetched and checked this record. Subscribe to its
  // cache entry without starting a second read or using a graph excerpt.
  const record = useKnowledgeRecordQuery(rootId, recordId, { enabled: false });
  if (
    !assistant ||
    record.isError ||
    record.data?.id !== recordId ||
    record.data.category !== 'meeting-transcript' ||
    !record.data.body
  )
    return null;
  return (
    <QuestionForm key={record.data.updated_at} transcript={record.data.body} />
  );
}
