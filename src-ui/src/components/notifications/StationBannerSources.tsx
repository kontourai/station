import { ConnectionBannerSource } from './ConnectionBannerSource';
import { HomeRecoveryBannerSource } from './HomeRecoveryBannerSource';

export default function StationBannerSources() {
  return (
    <>
      <ConnectionBannerSource />
      <HomeRecoveryBannerSource />
    </>
  );
}
