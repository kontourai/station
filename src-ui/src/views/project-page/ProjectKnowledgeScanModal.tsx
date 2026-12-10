import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { FolderGlyph, WarningGlyph } from '../../components/icons/Glyph';
import { describeReadFailure, ErrorState } from '../../components/state';

interface ProjectKnowledgeScanModalProps {
  projectWorkingDirectory?: string;
  /** Whether a search model is on, so the copy says only what the scan will do. */
  searchOn: boolean;
  scanInclude: string;
  scanExclude: string;
  scanning: boolean;
  scanFailure?: unknown;
  onClose: () => void;
  onScan: () => void;
  onScanIncludeChange: (value: string) => void;
  onScanExcludeChange: (value: string) => void;
}

export function ProjectKnowledgeScanModal({
  projectWorkingDirectory,
  searchOn,
  scanInclude,
  scanExclude,
  scanning,
  scanFailure,
  onClose,
  onScan,
  onScanIncludeChange,
  onScanExcludeChange,
}: ProjectKnowledgeScanModalProps) {
  return (
    <Dialog
      title="Index working directory"
      closeLabel="Close index working directory"
      onClose={onClose}
      size="sm"
      dismissible={!scanning}
      footer={
        <>
          <Button onClick={onClose} disabled={scanning}>
            Cancel
          </Button>
          <Button variant="primary" pending={scanning} onClick={onScan}>
            Index files
          </Button>
        </>
      }
    >
      <div className="project-page__scan-warning">
        <WarningGlyph /> Station reads the files in your working directory and
        adds them to this project&apos;s knowledge. It leaves out hidden files
        and folders, build folders, what your .gitignore names and any folder
        whose .gitignore it can&apos;t use, and reads a file again only when it
        has changed since it was indexed.{' '}
        {searchOn
          ? 'Agents can then search what it adds.'
          : 'Search is off, so agents cannot search these files until you turn it on in Customize.'}
      </div>
      <div className="project-page__scan-path">
        <FolderGlyph /> {projectWorkingDirectory}
      </div>
      <div className="project-page__scan-fields">
        <label className="project-page__scan-label">
          Include patterns
          <span className="project-page__scan-hint">
            comma-separated globs, e.g. src/**, docs/**
          </span>
          <input
            className="project-page__scan-input"
            type="text"
            value={scanInclude}
            onChange={(event) => onScanIncludeChange(event.target.value)}
            placeholder="Leave empty to include all"
          />
        </label>
        <label className="project-page__scan-label">
          Exclude patterns
          <span className="project-page__scan-hint">
            comma-separated globs, e.g. **/*.test.ts. Hidden files, build
            folders and what .gitignore names are already left out.
          </span>
          <input
            className="project-page__scan-input"
            type="text"
            value={scanExclude}
            onChange={(event) => onScanExcludeChange(event.target.value)}
            placeholder="Leave empty to add no more"
          />
        </label>
      </div>
      {scanFailure != null && (
        <ErrorState
          variant="compact"
          title="Couldn't index the working directory"
          description={describeReadFailure(scanFailure)}
        />
      )}
    </Dialog>
  );
}
