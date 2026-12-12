import { createHash } from 'node:crypto';
import {
  isProjectKnowledgeRoot,
  type KnowledgeStoreRoot,
} from '@kontourai/station-contracts/knowledge-store';
import type { ProjectS3Source } from '@kontourai/station-contracts/project';
import { knowledgeRootIncarnationKey } from '@kontourai/station-shared/knowledge-root-identity';
import { assertNoPrivateRootOverlap } from '../../knowledge-store/root-path-privacy.js';
import type {
  DelegationResultOwner,
  DelegationResultStore,
} from '../orchestration/delegation-result-delivery.js';

interface DelegatedKnowledgePorts {
  delegated(sessionId: string): boolean;
  conversationOf(sessionId: string): string;
  currentProjectId(slug: string): string | undefined;
  record(sessionId: string):
    | {
        principal?: { id: string };
        localProjectId?: string;
        projectIdSource?: string;
        projectSlug?: string;
      }
    | undefined;
  mayView(owner: string, projectId: string): boolean;
  roots(): KnowledgeStoreRoot[];
  s3Sources(projectId: string): ProjectS3Source[];
  store(): DelegationResultStore | undefined;
  enabled(): boolean;
}

// Include the issued generation, even if a path and root ID are reused.
// Neither the receipt nor its logs need source paths, contents or credentials.
function digest(owner: string, source: KnowledgeStoreRoot | ProjectS3Source) {
  const registration =
    'storeRoot' in source
      ? knowledgeRootIncarnationKey(source)
      : [
          source.id,
          source.projectId,
          source.createdAt,
          source.accountId,
          source.region,
          source.bucket,
          source.prefix,
        ];
  return createHash('sha256')
    .update(JSON.stringify([owner, registration]))
    .digest('hex');
}

export function delegatedKnowledge(ports: DelegatedKnowledgePorts) {
  const isChild = (session: string) => {
    const conversation = ports.conversationOf(session);
    return (
      ports.delegated(session) ||
      (session !== conversation && ports.delegated(conversation))
    );
  };
  function mayShare(
    owner: DelegationResultOwner,
    child: string,
    parent: string,
    reads: readonly string[],
  ) {
    if (
      !ports.enabled() ||
      ports.conversationOf(child) !== owner.childConversationId ||
      ports.conversationOf(parent) !== owner.parentConversationId
    )
      return false;
    const from = ports.record(child);
    const to = ports.record(parent);
    const project = from?.localProjectId;
    const user = owner.actor.userId;
    if (
      !project ||
      !from?.projectSlug ||
      from.principal?.id !== user ||
      to?.principal?.id !== user ||
      from.projectIdSource !== 'session-record' ||
      to.projectIdSource !== 'session-record' ||
      to.localProjectId !== project ||
      from.projectSlug !== to.projectSlug ||
      ports.currentProjectId(from.projectSlug) !== project ||
      !ports.mayView(user, project)
    )
      return false;
    const roots = ports.roots();
    const outstanding = new Set(reads);
    for (const root of roots) {
      if (
        !isProjectKnowledgeRoot(root, project) ||
        root.scope.kind !== 'project' ||
        root.scope.projectSlug !== from.projectSlug ||
        !root.registrationId
      )
        continue;
      if (outstanding.delete(digest(user, root)))
        assertNoPrivateRootOverlap(root, roots);
    }
    if (outstanding.size) {
      for (const source of ports.s3Sources(project))
        if (source.projectId === project)
          outstanding.delete(digest(user, source));
    }
    if (outstanding.size) return false;
    // The parent may itself pass these findings up a delegation chain.
    return (
      !isChild(parent) ||
      ports
        .store()
        ?.rememberKnowledgeReads(owner.parentConversationId, reads) === true
    );
  }
  return {
    isChild,
    mayShare,
    remember(
      session: string,
      owner: string,
      sources: readonly (KnowledgeStoreRoot | ProjectS3Source)[],
    ) {
      if (!sources.length || !isChild(session)) return true;
      if (
        !ports.enabled() ||
        !sources.every(
          (source) =>
            !('storeRoot' in source) ||
            (source.registrationId &&
              isProjectKnowledgeRoot(source, source.projectId)),
        )
      )
        return false;
      return (
        ports.store()?.rememberKnowledgeReads(
          ports.conversationOf(session),
          sources.map((source) => digest(owner, source)),
        ) === true
      );
    },
    // get_task and get_task_events can carry the same text as automatic delivery.
    // Use the resolved local snapshot, never a request-supplied Task alias.
    mayReadResult(parent: string, snapshot: unknown) {
      try {
        if (
          !snapshot ||
          typeof snapshot !== 'object' ||
          !('currentSessionId' in snapshot) ||
          typeof snapshot.currentSessionId !== 'string'
        )
          return false;
        if (
          'environment' in snapshot &&
          snapshot.environment &&
          typeof snapshot.environment === 'object' &&
          'kind' in snapshot.environment &&
          snapshot.environment.kind !== 'current'
        )
          return true;
        const child = snapshot.currentSessionId;
        const id = ports.conversationOf(child);
        const store = ports.store();
        if (!store) return false;
        const reads = store.knowledgeReads(id);
        if (!reads.length) return true;
        const owner = store.owner(id);
        return !!owner && mayShare(owner, child, parent, reads);
      } catch {
        return false;
      }
    },
  };
}
