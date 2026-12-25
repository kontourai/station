import { type ReactNode, useId } from 'react';
import { Checkbox } from '../../components/Checkbox';
import { Count } from '../../components/Count';
import {
  ArrowDownGlyph,
  ArrowRightGlyph,
  TrashGlyph,
} from '../../components/icons/Glyph';
import { plural } from '../../utils/plural';
import type { DocMeta } from './types';

interface ProjectKnowledgeDocGroupProps {
  title: string;
  icon: ReactNode;
  docs: DocMeta[];
  open: boolean;
  allSelected: boolean;
  onToggleOpen: () => void;
  onToggleAll: () => void;
  headerMeta?: ReactNode;
  children?: ReactNode;
  onToggleDoc: (id: string) => void;
  onDeleteDoc: (doc: DocMeta) => void;
  onViewDoc: (doc: DocMeta) => void;
  selectedDocs: Set<string>;
}

export function ProjectKnowledgeDocGroup({
  title,
  icon,
  docs,
  open,
  allSelected,
  onToggleOpen,
  onToggleAll,
  headerMeta,
  children,
  onToggleDoc,
  onDeleteDoc,
  onViewDoc,
  selectedDocs,
}: ProjectKnowledgeDocGroupProps) {
  return (
    <div className="project-page__doc-group">
      <div className="project-page__doc-group-heading">
        <button
          type="button"
          className="project-page__doc-group-header"
          aria-expanded={open}
          onClick={onToggleOpen}
        >
          <span className="project-page__doc-group-chevron" aria-hidden="true">
            {open ? <ArrowDownGlyph /> : <ArrowRightGlyph />}
          </span>
          <span className="project-page__doc-group-icon">{icon}</span>
          <span className="project-page__doc-group-label">{title}</span>
          {docs.length > 0 && (
            <span className="project-page__doc-group-count">
              {plural(docs.length, 'file')}
            </span>
          )}
        </button>
        {docs.length > 0 && (
          <div className="project-page__doc-check">
            <Checkbox checked={allSelected} onChange={onToggleAll}>
              <span className="sr-only">{`Select all files in ${title}`}</span>
            </Checkbox>
          </div>
        )}
      </div>
      {open && (
        <div className="project-page__doc-group-body">
          {headerMeta}
          {children}
          {docs.map((doc) => (
            <ProjectDocRow
              key={doc.id}
              doc={doc}
              selected={selectedDocs.has(doc.id)}
              onToggleSelected={() => onToggleDoc(doc.id)}
              onDelete={() => onDeleteDoc(doc)}
              onView={() => onViewDoc(doc)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function ProjectDocRow({
  doc,
  selected,
  onToggleSelected,
  onDelete,
  onView,
}: {
  doc: DocMeta;
  selected: boolean;
  onToggleSelected: () => void;
  onDelete: () => void;
  onView: () => void;
}) {
  const countId = useId();
  return (
    <div className="project-page__doc">
      <div className="project-page__doc-check">
        <Checkbox checked={selected} onChange={onToggleSelected}>
          <span className="sr-only">{`Select ${doc.filename}`}</span>
        </Checkbox>
      </div>
      <button
        type="button"
        className="project-page__doc-open"
        aria-label={`Open ${doc.filename}`}
        aria-describedby={countId}
        onClick={onView}
      >
        <span className="project-page__doc-name">{doc.filename}</span>
        <span id={countId} className="project-page__doc-count">
          {doc.textLost ? (
            <span className="project-page__doc-lost">Text lost</span>
          ) : (
            <>
              <Count value={doc.chunkCount} />{' '}
              {doc.chunkCount === 1 ? 'chunk' : 'chunks'}
            </>
          )}
        </span>
      </button>
      <button
        type="button"
        className="project-page__doc-remove"
        onClick={onDelete}
        aria-label={`Remove ${doc.filename}`}
        title="Remove document"
      >
        <TrashGlyph />
      </button>
    </div>
  );
}
