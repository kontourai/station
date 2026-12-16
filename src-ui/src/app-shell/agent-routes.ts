export const AGENT_PAGE_TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'instructions', label: 'Instructions' },
  { key: 'skills', label: 'Skills' },
  { key: 'tools', label: 'Tools' },
  { key: 'runs-on', label: 'Runs on' },
  { key: 'permissions', label: 'Permissions' },
  { key: 'advanced', label: 'Advanced' },
] as const;

export type AgentPageTab = (typeof AGENT_PAGE_TABS)[number]['key'];

export function isAgentPageTab(value: string): value is AgentPageTab {
  return AGENT_PAGE_TABS.some(({ key }) => key === value);
}

export function agentPagePath(slug: string, tab?: AgentPageTab) {
  const agentPath = `/agents/${encodeURIComponent(slug)}`;
  return tab ? `${agentPath}/${tab}` : agentPath;
}
