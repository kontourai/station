import { relativeTime } from '../../utils/relativeTime';
import type { DocMeta } from './types';

/** The one compact time format, for an ISO stamp. */
export function timeAgo(iso: string) {
  return relativeTime(Date.parse(iso), Date.now());
}

export function splitKnowledgeDocs(docs: DocMeta[], selectedNs: string | null) {
  const filteredDocs = selectedNs
    ? docs.filter((doc) => (doc.namespace || 'default') === selectedNs)
    : docs;

  return {
    filteredDocs,
    dirDocs: filteredDocs.filter((doc) => doc.source === 'directory-scan'),
    uploadDocs: filteredDocs.filter((doc) => doc.source !== 'directory-scan'),
  };
}
