import { useTelemetrySecretBindingsQuery } from '@kontourai/station-sdk/secret-bindings-query';
import { Select } from '@kontourai/ui/react';
import { InlineLink } from '../../components/InlineLink';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import type { RegistryRowComponentProps } from './registry-row-types';
import { SettingsPageRow as PageRow } from './SettingsPageRow';

/**
 * The key for a receiver, picked by name from the saved keys. Station keeps
 * only which key it is; a key still has to be allowed for the exact address.
 */
export function TelemetryKeyRow({
  definition,
  value,
  readOnly,
  onChange,
}: RegistryRowComponentProps) {
  const scope = useHostRequestAuthorityScope();
  const keys = useTelemetrySecretBindingsQuery(scope?.apiBase ?? '', {
    requestScope: scope ?? undefined,
    enabled: Boolean(scope),
  });
  const transport =
    definition.key === 'otelTelemetryKeyRef' ? 'otel' : 'product';
  const chosen = typeof value === 'string' ? value : '';
  const usable =
    keys.data?.filter(
      (key) => !key.revokedAt && (!key.owner || key.owner.kind === 'instance'),
    ) ?? [];
  const key = usable.find((entry) => entry.id === chosen);
  const allowed = key?.telemetryDestinationGrants?.some(
    (grant) => grant.transport === transport,
  );
  return (
    <PageRow
      label={definition.label}
      description={
        chosen && keys.data && !key ? (
          'The chosen key is gone, so nothing can be sent with it. Pick another one.'
        ) : key && !allowed ? (
          <>
            {key.name} isn’t allowed for this yet. Allow it under{' '}
            <InlineLink to="/customize/tools">Tools</InlineLink>, in a tool
            server’s saved keys.
          </>
        ) : (
          'Only if the receiver asks for one.'
        )
      }
      control={
        <Select
          aria-label={definition.label}
          value={chosen}
          disabled={readOnly || !keys.data}
          onChange={(event) => onChange(event.target.value || null)}
        >
          <option value="">No key</option>
          {chosen && !key && <option value={chosen}>{chosen}</option>}
          {usable.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name}
            </option>
          ))}
        </Select>
      }
    />
  );
}
