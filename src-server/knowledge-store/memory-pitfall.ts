import { AsyncLocalStorage } from 'node:async_hooks';

export interface MemoryToolAction {
  toolName: string;
  command?: string;
}

export type MemoryPitfallCheck = (
  action: MemoryToolAction,
) => Promise<string | undefined>;

const currentCheck = new AsyncLocalStorage<{
  sessionId: string;
  check?: MemoryPitfallCheck;
}>();

export async function withMemoryPitfallCheck<T>(
  sessionId: string,
  check: MemoryPitfallCheck,
  run: () => Promise<T>,
): Promise<T> {
  const scope: { sessionId: string; check?: MemoryPitfallCheck } = {
    sessionId,
    check,
  };
  try {
    return await currentCheck.run(scope, run);
  } finally {
    scope.check = undefined;
  }
}

export async function readMemoryPitfall(
  sessionId: string | undefined,
  action: MemoryToolAction,
): Promise<string | undefined> {
  const scope = currentCheck.getStore();
  if (scope?.check && scope.sessionId === sessionId) {
    try {
      return await scope.check(action);
    } catch {
      return undefined;
    }
  }
}

export function matchesMemoryPitfall(
  value: string,
  action: MemoryToolAction,
): boolean {
  for (const match of value.matchAll(/`([^`\r\n]{1,240})`/g)) {
    const pattern = match[1]?.trim();
    if (!pattern) continue;
    if (pattern.startsWith('tool:')) {
      if (pattern.slice('tool:'.length) === action.toolName) return true;
    } else if (pattern === action.command) {
      return true;
    }
  }
  return false;
}
