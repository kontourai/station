/**
 * A Station connected through the pinned local listener (#6019) holds a
 * host-enrolled credential. The webview can neither trust that listener's
 * certificate nor hold the credential, so its sockets and uploads go through
 * the native shell, which pins the listener's key (`pinned_socket.rs`,
 * `station_native_attachment_upload`). Every other Station is unchanged.
 */
const HOST_ENROLLED_PREFIX = 'host-enrolled:';

export function isPinnedConnection(
  connection: { credentialRef?: { id?: string } | null } | null | undefined,
): boolean {
  const id = connection?.credentialRef?.id;
  return (
    typeof id === 'string' &&
    id.slice(0, HOST_ENROLLED_PREFIX.length).toLowerCase() ===
      HOST_ENROLLED_PREFIX
  );
}
