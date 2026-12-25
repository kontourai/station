import { branchLabel } from '../../utils/branchLabel';
import { Count } from '../Count';
import { BranchGlyph } from '../icons/Glyph';
import { Tag } from '../Tag';
import { GitTooltip } from './GitTooltip';

interface GitData {
  branch: string;
  versionControl?: 'jj';
  changes: string[];
  staged: number;
  unstaged: number;
  untracked: number;
  lastCommit: {
    sha: string;
    author: string;
    relativeTime: string;
    message: string;
  } | null;
  ahead: number;
  behind: number;
}

export function GitBadge({ git }: { git: GitData }) {
  return (
    <GitTooltip git={git}>
      <Tag className="git-ref">
        <span className="git-ref__branch">
          <BranchGlyph className="git-ref__icon" /> {branchLabel(git)}
        </span>
        {git.changes.length > 0 && (
          <Count quiet tone="warning" value={`+${git.changes.length}`} />
        )}
      </Tag>
    </GitTooltip>
  );
}
