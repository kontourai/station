/**
 * The Feature Preview that offers an engine's Program field and Environment
 * editor on its page. The page reads it to show the controls, and the two
 * routes they save through read it to refuse a change to an engine's program
 * while it is off. Those routes' command-authority checks, and writes to an
 * engine's environment, do not depend on it.
 */
export const ENGINE_LAUNCH_SETTINGS_PREVIEW_ID = 'engine-launch-settings';
