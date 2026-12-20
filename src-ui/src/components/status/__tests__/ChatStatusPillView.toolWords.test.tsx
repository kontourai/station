/**
 * @vitest-environment jsdom
 *
 * The status pill names a running tool in words. Its phrase tables stay out
 * of the first-paint bundle and load only while a tool runs; the pill
 * re-renders with the words once they land.
 */
import { render, waitFor } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import {
  ChatWorkspacePreviewContext,
  DEFAULT_CHAT_WORKSPACE_PREVIEW,
} from '../../../app-shell/chat-workspace-preview';
import { ChatStatusPillView } from '../ChatStatusPillView';

describe('ChatStatusPillView — a running tool in words', () => {
  test('loads the phrases while a tool runs and shows them', async () => {
    render(
      <ChatWorkspacePreviewContext.Provider
        value={{ ...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled: true }}
      >
        <ChatStatusPillView
          input={{
            approvalCount: 0,
            turnLive: true,
            waitingOnUser: false,
            activity: {
              conversationId: 'c',
              asOfSequence: 1,
              openTurn: {
                threadId: 't',
                turnId: 'u',
                startedAt: '2026-09-29T00:00:00Z',
              },
              runningTools: [
                {
                  name: 'TodoWrite',
                  callId: 'call-1',
                  startedAt: '2026-09-29T00:01:00Z',
                },
              ],
            },
          }}
          onRevealApproval={() => {}}
          onRepair={() => {}}
          onMounted={() => {}}
        />
      </ChatWorkspacePreviewContext.Provider>,
    );
    await waitFor(() =>
      expect(
        document.querySelector('.chat-status-pill__label')?.textContent,
      ).toBe('Working · Updating the plan'),
    );
  });
});
