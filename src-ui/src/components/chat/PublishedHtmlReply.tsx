import type {
  HtmlReplyActionTargets,
  HtmlReplyChoice,
  HtmlReplyReference,
  PublishedHtmlReply as StoredPage,
} from '@kontourai/station-contracts/html-reply';
import { isHtmlReplyChoices } from '@kontourai/station-contracts/html-reply';
import { getJson } from '@kontourai/station-sdk';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useContext, useId, useState } from 'react';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
import { useResolvedThemeMode } from '../../hooks/useResolvedThemeMode';
import { TASK_SHAPING_INSTRUCTION } from '../../lib/task-shaping';
import { Button } from '../Button';
import { useOptionalConversationConnection } from '../conversation/ConversationConnectionContext';
import { describeReadFailure, SkeletonBlock } from '../state';
import { HtmlReply } from './HtmlReply';
import { HtmlReplyActions } from './HtmlReplyActions';
import { HtmlReplyChoiceDraftContext } from './HtmlReplyActionsContext';

export function PublishedHtmlReply({
  reference,
  mode = 'transcript',
}: {
  reference: HtmlReplyReference;
  mode?: 'transcript' | 'board' | 'beside';
}) {
  const host = useApiBase();
  const hostAuthority = useHostRequestAuthorityScope();
  const target = useOptionalConversationConnection();
  const apiBase = target?.apiBase ?? host.apiBase;
  const authority = target?.requestScope ?? hostAuthority;
  const theme = useResolvedThemeMode();
  const query = useQuery({
    queryKey: [
      'html-reply',
      apiBase,
      authority?.authorityKey,
      reference.sessionId,
      reference.pageId,
    ],
    queryFn: async ({ signal }) => {
      const response = await getJson(
        `${apiBase}/api/html-replies/${encodeURIComponent(reference.sessionId)}/${encodeURIComponent(reference.pageId)}`,
        { signal, requestScope: authority, maxResponseBytes: 10 * 1024 * 1024 },
      );
      if (!response.ok)
        throw new Error(
          'This page is unavailable or you no longer have access.',
        );
      const body: {
        success: boolean;
        data?: StoredPage;
        frameOrigin?: string;
        interactive?: boolean;
        actions?: HtmlReplyActionTargets;
      } = await response.json();
      if (
        !body.success ||
        !body.data ||
        body.data.reference?.pageId !== reference.pageId ||
        body.data.reference?.sessionId !== reference.sessionId
      )
        throw new Error('This page is unavailable.');
      return {
        page: body.data,
        frameOrigin: body.frameOrigin ?? '',
        interactive: body.interactive === true,
        targets: body.actions,
      };
    },
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  if (query.error)
    return (
      <p role="status">
        Visual reply unavailable:{' '}
        {describeReadFailure(query.error, target?.station)}
      </p>
    );
  if (!query.data) return <SkeletonBlock label="Loading visual reply" />;
  const { page, frameOrigin, interactive, targets } = query.data;
  if (mode === 'beside' && !interactive)
    return <p role="status">Visual reply actions are off on this Station.</p>;
  if (interactive && mode === 'transcript')
    return (
      <InteractiveHtmlReply
        key={JSON.stringify([
          apiBase,
          authority?.authorityKey,
          reference.sessionId,
          reference.pageId,
        ])}
        page={page}
        frameOrigin={frameOrigin}
        theme={theme}
        apiBase={apiBase}
        authority={authority}
        targets={targets}
      />
    );
  return <HtmlReply page={page} frameOrigin={frameOrigin} theme={theme} />;
}

const designRequests = [
  [
    'Explore another direction',
    'Show an alternative for the same flow. Compare the trade-offs and keep both versions.',
  ],
  [
    'Refine this design',
    'Ask what I want to change, then publish a revised clickable version. Keep the original.',
  ],
  [
    'Use this design',
    `Use this design as the reference. Include its page ID and core interactions in the goal.\n${TASK_SHAPING_INSTRUCTION}`,
  ],
  [
    'Build a working version',
    'Build the smallest working flow based on this design. Compare the result with the reference and report any differences.',
  ],
] as const;

function InteractiveHtmlReply({
  page,
  frameOrigin,
  theme,
  apiBase,
  authority,
  targets,
}: {
  page: StoredPage;
  frameOrigin: string;
  theme: 'light' | 'dark';
  apiBase: string;
  authority: ReturnType<typeof useHostRequestAuthorityScope>;
  targets?: HtmlReplyActionTargets;
}) {
  const draft = useContext(HtmlReplyChoiceDraftContext);
  const choiceBarId = useId();
  const reasonId = `${choiceBarId}-unavailable`;
  const [highlighted, setHighlighted] = useState<string>();
  const [notice, setNotice] = useState('');
  const draftTarget =
    draft &&
    (draft.conversationId === page.conversationId ||
      draft.sessionId === page.reference.sessionId)
      ? draft
      : null;
  const choices = isHtmlReplyChoices(page.choices) ? page.choices : undefined;
  const highlight = useCallback(
    (id: string) => {
      if (choices?.some((choice) => choice.id === id)) setHighlighted(id);
    },
    [choices],
  );
  const choose = (choice: HtmlReplyChoice) => {
    if (draftTarget?.prefill(choice, page))
      setNotice('Choice added to the reply draft.');
    else setNotice('Couldn’t add this choice to the reply draft.');
  };
  return (
    <>
      <HtmlReply
        page={page}
        frameOrigin={frameOrigin}
        theme={theme}
        choiceHints={!!choices}
        onHighlightChoice={highlight}
      />
      {choices && (
        <fieldset className="html-reply__choices" aria-label="Reply choices">
          {!draftTarget && (
            <div
              className="html-reply__choice-reason"
              id={reasonId}
              role="status"
            >
              Choices are available when the reply composer is ready.
            </div>
          )}
          {choices.map((choice) => {
            const label = `Choose ${choice.label}`;
            const summaryId = `${choiceBarId}-${choice.id}-summary`;
            const description = [
              !draftTarget && reasonId,
              choice.summary && summaryId,
            ]
              .filter(Boolean)
              .join(' ');
            const current = highlighted === choice.id;
            return (
              <Button
                key={choice.id}
                type="button"
                size="sm"
                variant={current ? 'primary' : 'secondary'}
                aria-label={label}
                aria-describedby={description || undefined}
                aria-current={current || undefined}
                disabled={!draftTarget}
                onClick={() => choose(choice)}
              >
                <span>
                  {label}
                  {choice.summary && (
                    <span className="html-reply__choice-summary" id={summaryId}>
                      {choice.summary}
                    </span>
                  )}
                </span>
              </Button>
            );
          })}
        </fieldset>
      )}
      {notice && <p role="status">{notice}</p>}
      <HtmlReplyActions
        designActions={
          draftTarget?.buildGuide
            ? designRequests.map(([label, request]) => ({
                key: label,
                label,
                onSelect: () => {
                  const { pageId, sessionId } = page.reference;
                  const added = draftTarget.prefill(
                    `${request}\nVisual reply ${pageId} from Session ${sessionId}`,
                    page,
                  );
                  setNotice(
                    added
                      ? 'Request added to the reply draft.'
                      : 'Couldn’t update the draft.',
                  );
                },
              }))
            : undefined
        }
        reference={page.reference}
        targets={targets}
        apiBase={apiBase}
        authority={authority}
      />
    </>
  );
}
