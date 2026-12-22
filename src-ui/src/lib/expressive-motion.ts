/**
 * Everything Expressive motion adds to the page, fetched as one chunk by
 * `loadComponentMotion` (lib/component-motion.ts) once someone chooses
 * Expressive: the component transitions sheet, the closing copy and the page
 * transitions.
 */
import '../styles/component-motion.css';

export { routeTransitions } from '../app-shell/route-view-transition-start';
export { playExitGhost } from './component-motion-exit';
