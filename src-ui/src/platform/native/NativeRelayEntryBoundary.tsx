import { useConnections } from '@kontourai/station-connect';
import { type ReactNode, useState } from 'react';
import { LazyBoundary } from '../../components/LazyBoundary';
import { StartupScreen } from '../../components/StartupScreen';
import { usePlatformProfile } from '../PlatformProfileContext';

const loadMemberShell = () =>
  import('../../views/native-relay/NativeRelayMemberShell').then((module) => ({
    default: module.NativeRelayMemberShell,
  }));

function StationChoice({ children }: { children: ReactNode }) {
  const [otherOptions, setOtherOptions] = useState(false);
  if (otherOptions) return children;
  return (
    <LazyBoundary
      load={loadMemberShell}
      componentProps={{ onOtherOptions: () => setOtherOptions(true) }}
      pending={<StartupScreen message="Loading saved Stations" />}
    />
  );
}

export function NativeRelayEntryBoundary({
  children,
}: {
  children: ReactNode;
}) {
  const profile = usePlatformProfile();
  const { activeConnection, connections } = useConnections();
  if (!profile.isTauri) return children;
  if (!activeConnection && connections.some((item) => item.nativeBrokerRoute))
    return <StationChoice>{children}</StationChoice>;
  if (!activeConnection?.nativeBrokerRoute) return children;
  return (
    <LazyBoundary
      load={loadMemberShell}
      componentProps={{}}
      pending={<StartupScreen message="Preparing shared Projects" />}
    />
  );
}
