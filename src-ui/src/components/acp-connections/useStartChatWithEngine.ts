import {
  useMaterializeEngineAgentMutation,
  useModelPickerCatalogQuery,
} from '@kontourai/station-sdk';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useAgents } from '../../contexts/AgentsContext';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { dispatchNewChatIntent } from '../../lib/newChatIntent';
import { userFacingErrorMessage } from '../../utils/errorText';
import { useDockProject } from '../../workspace-panes/useDockProject';
import { GLOBAL_CONTEXT } from '../modals/new-chat-modal-utils';

/** How long to wait for a just-made Agent to reach the Agent list. */
const START_CHAT_AGENT_WAIT_MS = 15_000;

interface PendingStart {
  slug: string;
  connectionId: string;
  context: string;
  engineName: string;
  isCurrent: () => boolean;
}

/**
 * "Start a chat with <engine>" after a setup lands on Ready. The engine's
 * Agent comes from the one find-or-create path (`/agents/materialize-engine`,
 * the same one New chat's Enable posts), so an engine whose connect already
 * made its Agent gets that Agent back, never a second one. The chat opens in
 * Agent's Project when it owns one, otherwise the dock's current Project
 * or no Project; the person still sends the first message.
 *
 * New chat only selects an Agent its list holds, and a new Agent activates
 * after the write answers, so the request waits (bounded) until the list has
 * it rather than opening New chat on "no longer available".
 */
export function useStartChatWithEngine() {
  const requestScope = useHostRequestAuthorityScope();
  const materialize = useMaterializeEngineAgentMutation({ requestScope });
  const inFlight = useRef<typeof requestScope>(undefined);
  const queryClient = useQueryClient();
  const agents = useAgents();
  // New chat lists an Agent only once both its own row and its engine's
  // connection are in these two reads; it does not wait for either.
  const { data: pickerCatalog } = useModelPickerCatalogQuery() as {
    data?: { agentConnections?: Array<{ id: string }> };
  };
  const pickerConnections = pickerCatalog?.agentConnections;
  const { projectSlug } = useDockProject();
  const [attempt, setAttempt] = useState<{
    authorityKey?: string;
    pending?: boolean;
    waiting?: PendingStart;
    notice?: string;
  }>({});
  const authorityKey = requestScope?.authorityKey;
  const active = attempt.authorityKey === authorityKey ? attempt : undefined;
  const waiting = active?.waiting;
  const pending = !!active?.pending;
  const notice = active?.notice ?? null;

  const ready =
    waiting &&
    agents.some((agent) => agent.slug === waiting.slug) &&
    pickerConnections?.some(
      (connection) => connection.id === waiting.connectionId,
    );

  useEffect(() => {
    if (!waiting) return;
    const finish = (notice?: string) => {
      inFlight.current = undefined;
      setAttempt({ authorityKey, notice });
    };
    if (ready) {
      // The dock registers its new listener in the same effect pass.
      const dispatch = setTimeout(() => {
        if (!waiting.isCurrent()) return finish();
        const claimed = dispatchNewChatIntent({
          selection: { context: waiting.context, agentSlug: waiting.slug },
        });
        finish(
          claimed
            ? undefined
            : `Open Chat to start a chat with ${waiting.engineName}.`,
        );
      }, 0);
      return () => clearTimeout(dispatch);
    }
    const refresh = setInterval(() => {
      if (!waiting.isCurrent()) return;
      void queryClient.invalidateQueries({ queryKey: ['agents'] });
      void queryClient.invalidateQueries({
        queryKey: ['model-picker-catalog'],
      });
    }, 1_500);
    const timer = setTimeout(() => {
      finish(
        waiting.isCurrent()
          ? `${waiting.engineName}'s Agent is still starting.`
          : undefined,
      );
    }, START_CHAT_AGENT_WAIT_MS);
    return () => {
      clearInterval(refresh);
      clearTimeout(timer);
    };
  }, [waiting, ready, queryClient, authorityKey]);

  const start = async (connectionId: string, engineName: string) => {
    if (inFlight.current?.isCurrent()) return;
    if (!requestScope?.isCurrent()) {
      setAttempt({
        authorityKey,
        notice: 'Your access changed. Reopen this engine.',
      });
      return;
    }
    inFlight.current = requestScope;
    setAttempt({ authorityKey, pending: true });
    try {
      const { data } = await materialize.mutateAsync(connectionId);
      if (!requestScope.isCurrent()) {
        if (inFlight.current === requestScope) {
          inFlight.current = undefined;
          setAttempt({});
        }
        return;
      }
      const agent = data as { slug?: string; project?: string };
      if (!agent.slug) throw new Error('Station did not name its Agent.');
      setAttempt({
        authorityKey,
        pending: true,
        waiting: {
          slug: agent.slug,
          connectionId,
          // An Agent owned by a Project only runs in it.
          context: agent.project ?? projectSlug ?? GLOBAL_CONTEXT,
          engineName,
          isCurrent: requestScope.isCurrent,
        },
      });
    } catch (error) {
      if (inFlight.current !== requestScope) return;
      inFlight.current = undefined;
      setAttempt({
        authorityKey,
        notice: requestScope.isCurrent()
          ? `Could not start a chat with ${engineName}: ${userFacingErrorMessage(error)}`
          : undefined,
      });
    }
  };

  return { start, pending, notice };
}
