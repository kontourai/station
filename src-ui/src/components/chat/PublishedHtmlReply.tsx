import type {
  HtmlReplyActionTargets,
  HtmlReplyChoice,
  HtmlReplyReference,
  PublishedHtmlReply as StoredPage,
} from '@kontourai/station-contracts/html-reply';
import { isHtmlReplyChoices } from '@kontourai/station-contracts/html-reply';
import { getJson } from '@kontourai/station-sdk';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useContext, useState } from 'react';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
import { useResolvedThemeMode } from '../../hooks/useResolvedThemeMode';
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
  const [highlighted, setHighlighted] = useState<string>();
  const [notice, setNotice] = useState('');
  const choices =
    draft &&
    (draft.conversationId === page.conversationId ||
      draft.sessionId === page.reference.sessionId) &&
    isHtmlReplyChoices(page.choices)
      ? page.choices
      : undefined;
  const highlight = useCallback(
    (id: string) => {
      if (choices?.some((choice) => choice.id === id)) setHighlighted(id);
    },
    [choices],
  );
  const choose = (choice: HtmlReplyChoice) => {
    if (draft?.prefill(choice, page))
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
          {choices.map((choice) => (
            <Button
              key={choice.id}
              type="button"
              size="sm"
              variant={highlighted === choice.id ? 'primary' : 'secondary'}
              title={choice.summary}
              data-highlighted={highlighted === choice.id || undefined}
              onClick={() => choose(choice)}
            >
              Choose {choice.label}
            </Button>
          ))}
        </fieldset>
      )}
      {notice && <p role="status">{notice}</p>}
      <HtmlReplyActions
        reference={page.reference}
        targets={targets}
        apiBase={apiBase}
        authority={authority}
      />
    </>
  );
}
