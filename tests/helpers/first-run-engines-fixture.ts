/**
 * Engines for a first-run Home that has found something to list, as
 * `/api/connections/agents` returns them. With none, first-run Home is the
 * engine choice instead (`first-run-05`, `assertFirstRunEngineChoice`).
 */
export const firstRunEngines = [
  {
    id: 'claude',
    kind: 'agent',
    type: 'claude',
    name: 'Claude Code',
    enabled: true,
    status: 'ready',
    capabilities: ['agent-runtime'],
    config: { engineId: 'claude' },
    prerequisites: [
      {
        id: 'claude-cli',
        name: 'Claude CLI',
        description: 'Claude CLI',
        status: 'installed',
        category: 'required',
      },
      {
        id: 'claude-auth',
        name: 'Claude sign-in',
        description: 'Claude sign-in',
        status: 'installed',
        category: 'required',
      },
    ],
    setup: { state: 'ready', detected: true, configured: true },
  },
  {
    id: 'opencode',
    kind: 'agent',
    type: 'acp',
    name: 'OpenCode',
    enabled: true,
    status: 'ready',
    capabilities: ['agent-runtime'],
    config: {},
    prerequisites: [
      {
        id: 'opencode-cli',
        name: 'OpenCode CLI',
        description: 'OpenCode CLI',
        status: 'installed',
        category: 'required',
      },
    ],
    setup: { state: 'ready', detected: true, configured: true },
  },
];
