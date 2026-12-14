import {
  invokeAgent,
  useFeaturePreviewsQuery,
  useKnowledgeRecordQuery,
} from '@kontourai/station-sdk';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { responseFields } from './compile';

async function ask(transcript: string, question: string) {
  const result = await invokeAgent(
    'compile',
    JSON.stringify({ question, transcript }),
    {
      schema: {
        type: 'object',
        properties: { answer: { type: 'string' }, quote: { type: 'string' } },
        required: ['answer', 'quote'],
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
    !('quote' in response) ||
    typeof response.quote !== 'string' ||
    !response.answer.trim()
  )
    throw new Error('The model returned an unreadable answer.');
  const quote = response.quote.trim();
  if (!quote || !transcript.includes(quote))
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
  const previews = useFeaturePreviewsQuery();
  // The Library has already fetched and checked this record. Subscribe to its
  // cache entry without starting a second read or using a graph excerpt.
  const record = useKnowledgeRecordQuery(rootId, recordId, { enabled: false });
  if (
    previews.isError ||
    !previews.data?.some(
      (item) => item.id === 'meeting-assistant' && item.enabled,
    ) ||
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
