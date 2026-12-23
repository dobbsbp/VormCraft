import { Gunzip } from 'fflate';

/** The most an undo step or History version may unpack to: as much as a whole design may be. */
export const MAX_UNPACKED_BYTES = 500_000_000;

/**
 * Unpack gzip, refusing to unpack past `max` bytes: a few kilobytes of a damaged or hostile file
 * could otherwise expand to gigabytes and take the app down. The input goes in a few kilobytes at
 * a time (fflate unpacks all it is given at once), so it stops within a few megabytes of the
 * limit (gzip packs at most about 1000 to 1), without making the whole thing first.
 */
export function gunzipLimited(bytes: Uint8Array, max = MAX_UNPACKED_BYTES): Uint8Array {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const g = new Gunzip((chunk) => {
    size += chunk.length;
    if (size > max) throw new Error(`it unpacks to more than ${Math.round(max / 1e6)} MB`);
    chunks.push(chunk);
  });
  const PIECE = 4096;
  if (!bytes.length) g.push(bytes, true);
  for (let i = 0; i < bytes.length; i += PIECE) g.push(bytes.subarray(i, i + PIECE), i + PIECE >= bytes.length);
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
