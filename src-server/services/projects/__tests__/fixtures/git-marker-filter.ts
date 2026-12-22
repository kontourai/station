export function markerFilter(marker: string) {
  const path = marker.replaceAll('\\', '/').replaceAll("'", "'\\''");
  return `touch '${path}' && cat`;
}
