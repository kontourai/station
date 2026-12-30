import { useBrandingQuery } from '@kontourai/station-sdk';
import { useState } from 'react';
import { rememberedBrandingName } from '../lib/branding-theme';

export function useBranding() {
  const { data, isLoading } = useBrandingQuery();
  const [lastName] = useState(rememberedBrandingName);
  return {
    appName: data?.appName ?? (lastName || 'Station'),
    logo: data?.logo ?? null,
    theme: data?.theme ?? null,
    welcomeMessage: data?.welcomeMessage ?? null,
    loading: isLoading,
    /** True once the server has answered; `theme: null` then means "none". */
    loaded: data !== undefined,
  };
}
