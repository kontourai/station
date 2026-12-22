import { useAuth } from '../../contexts/AuthContext';
import { getInitials } from '../../utils/layout';

import './BrandIcon.css';

interface UserIconProps {
  size?: number;
  className?: string;
  style?: React.CSSProperties;
}

export function UserIcon({ size = 20, className, style }: UserIconProps) {
  const { user } = useAuth();
  const name = user?.name || user?.alias || 'You';

  return (
    <div
      className={`brand-icon brand-icon--user ${className ?? ''}`}
      style={{
        width: size,
        height: size,
        // Never under 9px, the floor `.brand-icon__initials` holds.
        fontSize: Math.max(9, size / 2.67),
        ...style,
      }}
    >
      {getInitials(name)}
    </div>
  );
}
