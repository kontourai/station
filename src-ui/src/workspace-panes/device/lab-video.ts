// Each helper packet is a big-endian length, a tag, then the AVCC payload.
// Copy directly into a bounded packet even when a frame spans many HTTP reads.
export function videoPackets(
  consume: (type: number, data: Uint8Array<ArrayBuffer>) => void,
) {
  const header = new Uint8Array(4);
  let packet = header;
  let offset = 0;
  return (chunk: Uint8Array) => {
    while (chunk.length) {
      const n = Math.min(packet.length - offset, chunk.length);
      packet.set(chunk.subarray(0, n), offset);
      offset += n;
      chunk = chunk.subarray(n);
      if (offset < packet.length) continue;
      offset = 0;
      if (packet === header) {
        const length = new DataView(header.buffer).getUint32(0);
        if (!length || length > 8 * 1024 * 1024)
          throw new Error('Invalid video packet');
        packet = new Uint8Array(length);
      } else {
        consume(packet[0]!, packet.subarray(1));
        packet = header;
      }
    }
  };
}

export async function playVideo(
  body: ReadableStream<Uint8Array>,
  canvas: HTMLCanvasElement,
  signal: AbortSignal,
  ready: () => void,
) {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas unavailable');
  const reader = body.getReader();
  const stop = () => {
    void reader.cancel().catch(() => {});
  };
  let timer = setTimeout(stop, 15000);
  let key = false;
  const decoder = new VideoDecoder({
    output(frame) {
      try {
        if (signal.aborted) return;
        if (
          canvas.width !== frame.displayWidth ||
          canvas.height !== frame.displayHeight
        ) {
          canvas.width = frame.displayWidth;
          canvas.height = frame.displayHeight;
        }
        context.drawImage(frame, 0, 0);
        clearTimeout(timer);
        timer = setTimeout(stop, 20000);
        ready();
      } finally {
        frame.close();
      }
    },
    error: stop,
  });
  const feed = videoPackets((type, data) => {
    if (type === 7) throw new Error('Device session ended');
    if (type === 1) {
      if (data.length < 4) throw new Error('Invalid video description');
      const codec =
        'avc1.' +
        Array.from(data.subarray(1, 4), (n) =>
          n.toString(16).padStart(2, '0'),
        ).join('');
      decoder.configure({ codec, description: data, optimizeForLatency: true });
      key = false;
    }
    if (type === 2) key = true;
    if (key && (type === 2 || type === 3)) {
      if (decoder.decodeQueueSize >= 12) {
        key = false;
        return;
      }
      decoder.decode(
        new EncodedVideoChunk({
          type: type === 2 ? 'key' : 'delta',
          timestamp: Math.round(performance.now() * 1000),
          data,
        }),
      );
    }
  });
  signal.addEventListener('abort', stop, { once: true });
  try {
    while (!signal.aborted) {
      const result = await reader.read();
      if (result.done) break;
      feed(result.value);
    }
  } finally {
    signal.removeEventListener('abort', stop);
    clearTimeout(timer);
    stop();
    if (decoder.state !== 'closed') decoder.close();
  }
}
