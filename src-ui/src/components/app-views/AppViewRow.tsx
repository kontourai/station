import { Button } from '../Button';
import { ProjectIcon } from '../icons/ProjectIcon';
import { PageRow } from '../PageRow';
import type { AttachedNoticeMessage } from '../state/AttachedNotice';
import { Tag } from '../Tag';

export function AppViewRow({
  name,
  icon,
  state,
  onClick,
  disabled,
  notice,
}: {
  name: string;
  icon?: string;
  state: string;
  onClick?: () => void;
  disabled?: boolean;
  notice?: AttachedNoticeMessage | null;
}) {
  return (
    <PageRow
      className="page-row--control-inline"
      title={name}
      notice={notice}
      icon={
        icon ? <ProjectIcon project={{ name, icon }} size={24} /> : undefined
      }
      control={
        onClick ? (
          <Button size="sm" disabled={disabled} onClick={onClick}>
            {state}
          </Button>
        ) : (
          <Tag>{state}</Tag>
        )
      }
    />
  );
}
