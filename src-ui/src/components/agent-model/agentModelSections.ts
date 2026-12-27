import { isDetectedEngineApp } from '@kontourai/station-contracts/agent-identity';
import type { AgentModelEntry } from '../../hooks/useAgentModelCatalog';
import type { SelectableModel } from '../../utils/modelCapabilities';

export function agentModelSections(entry: AgentModelEntry) {
  const sections = new Map<
    string,
    {
      key: string;
      label: string;
      models: SelectableModel[];
    }
  >();
  for (const model of entry.models) {
    const provider = model.catalogRoute?.providerId ?? model.providerId ?? '';
    const key = model.executionAgentId
      ? JSON.stringify(['engine', model.executionAgentId])
      : JSON.stringify(['provider', provider]);
    // A provider section reads as its connection's name ("Bedrock · Prod"),
    // never the raw connection id the section is keyed by.
    const label = model.executionAgentId
      ? (model.engineName ?? entry.name)
      : (model.providerName ?? provider);
    const section = sections.get(key);
    if (section) section.models.push(model);
    else sections.set(key, { key, label, models: [model] });
  }
  return [...sections.values()];
}

export function orderAgentModelEntries(
  entries: readonly AgentModelEntry[],
  defaultAgentSlug?: string,
) {
  return [...entries].sort(
    (a, b) =>
      Number(b.slug === defaultAgentSlug) -
        Number(a.slug === defaultAgentSlug) ||
      Number(isDetectedEngineApp(b)) - Number(isDetectedEngineApp(a)),
  );
}
