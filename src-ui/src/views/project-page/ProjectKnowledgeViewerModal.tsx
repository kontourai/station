import { Button } from '../../components/Button';
import { LazyMarkdown } from '../../components/chat/LazyMarkdown';
import { QuoteSurfaceCloseContext } from '../../components/chat/quote-surface';
import { Dialog } from '../../components/Dialog';
import {
  describeReadFailure,
  ErrorState,
  SkeletonBlock,
} from '../../components/state';
import { plural } from '../../utils/plural';
import type { DocMeta } from './types';

interface ProjectKnowledgeViewerModalProps {
  doc: DocMeta;
  content: string | undefined;
  loading: boolean;
  failure?: unknown;
  onRetry?: () => void;
  onClose: () => void;
}

export function ProjectKnowledgeViewerModal({
  doc,
  content,
  loading,
  failure,
  onRetry,
  onClose,
}: ProjectKnowledgeViewerModalProps) {
  return (
    <Dialog
      title={doc.filename}
      subtitle={plural(doc.chunkCount, 'chunk')}
      closeLabel="Close knowledge document"
      size="lg"
      historyMode="none"
      onClose={onClose}
    >
      {loading ? (
        <SkeletonBlock count={3} label="Loading content" />
      ) : failure != null || content === undefined ? (
        <ErrorState
          variant="compact"
          title="Couldn't load this document"
          description={describeReadFailure(failure)}
          action={onRetry && <Button onClick={onRetry}>Retry</Button>}
        />
      ) : !content ? (
        <p>This document is empty.</p>
      ) : doc.filename.endsWith('.md') ? (
        <div className="project-page__doc-viewer-markdown">
          <QuoteSurfaceCloseContext.Provider value={onClose}>
            <LazyMarkdown softBreaks={false}>{content}</LazyMarkdown>
          </QuoteSurfaceCloseContext.Provider>
        </div>
      ) : (
        <pre className="project-page__doc-viewer-content">{content}</pre>
      )}
    </Dialog>
  );
}
