/** Reads which engines there are, without running or asking any of them. */
export const NO_ENGINE_CHECKS = {
  includePrerequisites: false,
  includeModelCatalog: false,
  includeCommands: false,
} as const;
