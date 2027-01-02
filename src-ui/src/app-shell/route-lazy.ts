/**
 * `React.lazy` for a page. React keeps a rejected import for the life of the
 * component, so a page that failed while the Station was away could only come
 * back with a reload. The route boundary renews this one when it retries, and
 * only then: renewing on the rejection itself would import again on every
 * render while the Station is down.
 */
export { renewableLazy as routeLazy } from '../components/LazyBoundary';
