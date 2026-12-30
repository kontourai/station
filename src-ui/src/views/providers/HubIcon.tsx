import { BrandIcon } from '../../components/icons/BrandIcon';
import { PlugGlyph } from '../../components/icons/Glyph';
import type { ProviderConnection } from '../provider-settings/types';
import { addedByAddress, providerBrand } from './provider-rows';
import './HubIcon.css';

/** The one mark of a hub, a proxy or a custom endpoint: a plug. */
export function HubIcon({ name }: { name: string }) {
  return (
    <BrandIcon
      name={name}
      size={24}
      className="hub-icon"
      fallback={<PlugGlyph />}
    />
  );
}

/** A saved provider's mark, in the list and on its own page. */
export function ProviderIcon({
  provider,
}: {
  provider: Pick<ProviderConnection, 'name' | 'type' | 'config'>;
}) {
  const name = provider.name || provider.type;
  if (addedByAddress(provider)) return <HubIcon name={name} />;
  const brand = providerBrand(provider.type);
  return (
    <BrandIcon
      name={name}
      id={provider.type}
      icon={brand ? `brand:${brand}` : undefined}
      size={24}
    />
  );
}
