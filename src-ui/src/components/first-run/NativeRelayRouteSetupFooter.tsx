import { useState } from 'react';
import { Button } from '../Button';
import { LazyBoundary } from '../LazyBoundary';

const loadNativeRelayRouteProfiles = () =>
  import('../../views/connections-hub/RelayRouteProfiles').then((module) => ({
    default: module.RelayRouteProfiles,
  }));

export default function NativeRelayRouteSetupFooter() {
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <h3>Connect through a broker route</h3>
      <p>
        Save a Station and broker route when a direct address or pairing code is
        not available.
      </p>
      <Button
        aria-expanded={expanded}
        onClick={() => setExpanded((current) => !current)}
      >
        {expanded ? 'Hide broker route setup' : 'Set up a broker route'}
      </Button>
      {expanded ? (
        <LazyBoundary
          load={loadNativeRelayRouteProfiles}
          componentProps={{}}
          surface={{ id: 'broker-routes', label: 'broker routes' }}
          pending={null}
        />
      ) : null}
    </>
  );
}
