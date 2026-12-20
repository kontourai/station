import { Button } from '../Button';
import { ProjectIcon } from '../icons/ProjectIcon';
import { PageRow } from '../PageRow';
import { Tag } from '../Tag';

export function AppViewRow({
  name,
  icon,
  state,
  onClick,
  disabled,
}: {
  name: string;
  icon?: string;
  state: string;
  onClick?: () => void;
  disabled?: boolean;
}) {
  return (
    <PageRow
      className="page-row--control-inline"
      title={name}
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
