import type { KnowledgeStoreRoot } from '@kontourai/station-contracts/knowledge-store';
import type { ReactNode } from 'react';
import { KnowledgeSourceSearch } from './KnowledgeSourceSearch';
import { PageRow } from './PageRow';
import { Tag } from './Tag';

export function MarkdownFolderRow({
  root,
  control,
}: {
  root: KnowledgeStoreRoot;
  control?: ReactNode;
}) {
  return (
    <section aria-label={root.displayName} className="knowledge-folder">
      <PageRow
        className="page-row--control-inline"
        label={
          control ? (
            <details>
              <summary>{root.displayName}</summary>
              <code>{root.storeRoot}</code>
            </details>
          ) : (
            root.displayName
          )
        }
        tag={<Tag>Read only</Tag>}
        control={control}
      />
      <KnowledgeSourceSearch root={root} />
    </section>
  );
}
