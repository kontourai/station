import { type ReactNode, useState } from 'react';
import { Button } from './Button';
import { BranchGlyph } from './icons/Glyph';
import { Empty } from './state';
import './ConnectionGraph.css';

export interface ConnectionNode {
  key: string;
  icon: ReactNode;
  name: string;
  detail: string;
  tone?: 'active' | 'positive' | 'negative' | 'caution' | 'neutral';
  /** For a directed graph, the label or actions on the way to this node. */
  edge?: ReactNode;
  open?: () => void;
}

function Node({ node }: { node: ConnectionNode }) {
  const content = (
    <>
      <span className="connection-node__mark" aria-hidden="true">
        {node.icon}
      </span>
      <span>
        <strong>{node.name}</strong>
        <small>{node.detail}</small>
      </span>
    </>
  );
  return node.open ? (
    <Button
      className="connection-node"
      data-tone={node.tone}
      onClick={node.open}
    >
      {content}
    </Button>
  ) : (
    <div className="connection-node" data-tone={node.tone}>
      {content}
    </div>
  );
}

export function GraphToggle({
  expanded,
  toggle,
}: {
  expanded: boolean;
  toggle: () => void;
}) {
  return (
    <Button aria-expanded={expanded} onClick={toggle}>
      <BranchGlyph />
      Graph
    </Button>
  );
}

const pageSize = 8;
export function ConnectionGraph({
  label,
  source,
  center,
  links,
}: {
  label: string;
  source?: ConnectionNode;
  center: ConnectionNode;
  links: ConnectionNode[];
}) {
  const [limit, setLimit] = useState(pageSize);
  return (
    <div className="connection-graph">
      <section aria-label={label} className="connection-tree">
        {source && (
          <div className="connection-tree__source">
            <Node node={source} />
            {center.edge && (
              <div className="connection-edge">{center.edge}</div>
            )}
          </div>
        )}
        <Node node={center} />
        {links.length > 0 ? (
          <ul>
            {links.slice(0, limit).map((node) => (
              <li key={node.key}>
                {node.edge && (
                  <div className="connection-edge">{node.edge}</div>
                )}
                <Node node={node} />
              </li>
            ))}
          </ul>
        ) : (
          <Empty variant="compact" label="Nothing else to show." />
        )}
        {links.length > limit && (
          <Button onClick={() => setLimit(limit + pageSize)}>
            Show more ({links.length - limit})
          </Button>
        )}
      </section>
    </div>
  );
}
