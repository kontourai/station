import {
  ChecklistGlyph,
  EditGlyph,
  LockGlyph,
  MessageGlyph,
  PeopleGlyph,
  ShieldGlyph,
  SparkleGlyph,
} from '../icons/Glyph';
import type { GrantableProjectRole } from './projectRoles';

/** Keep the same scope visible to the sender and the person accepting. */
export function InvitationAccess({ role }: { role: GrantableProjectRole }) {
  return (
    <div className="invitation-access" role="status">
      <span>
        <ChecklistGlyph />
        Read all published Tasks in this Project
      </span>
      <span>
        <PeopleGlyph />
        Read messages and files in Project rooms and view shared layouts
      </span>
      {role === 'viewer' ? (
        <span>
          <LockGlyph />
          Read-only
        </span>
      ) : (
        <span>
          <MessageGlyph />
          The operator enables replies per browser
        </span>
      )}
      {(role === 'contributor' || role === 'admin') && (
        <>
          <span>
            <EditGlyph />
            Edit room notes and channels. Task briefs stay read-only.
          </span>
          <span>
            <SparkleGlyph />
            Agent requests need separate compute access.
          </span>
        </>
      )}
      {role === 'admin' && (
        <span>
          <ShieldGlyph />
          Manage members and shared layouts. Only the operator approves
          browsers.
        </span>
      )}
    </div>
  );
}
