import { Count } from '../../components/Count';
import { LazyMarkdown } from '../../components/chat/LazyMarkdown';
import { QuoteSurfaceCloseContext } from '../../components/chat/quote-surface';
import { Dialog } from '../../components/Dialog';
import { ErrorState, SkeletonBlock } from '../../components/state';
import type { DocMeta } from './types';

interface ProjectKnowledgeViewerModalProps {
  doc: DocMeta;
  content: string | undefined;
  loading: boolean;
  onClose: () => void;
}

export function ProjectKnowledgeViewerModal({
  doc,
  content,
  loading,
  onClose,
}: ProjectKnowledgeViewerModalProps) {
  return (
    <Dialog
      title={doc.filename}
      subtitle={
        <>
          <Count value={doc.chunkCount} /> chunks
        </>
      }
      closeLabel="Close knowledge document"
      onClose={onClose}
      size="lg"
    >
      {loading ? (
        <SkeletonBlock count={3} label="Loading content" />
      ) : content === undefined ? (
        <ErrorState variant="compact" title="Couldn't load the document" />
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
