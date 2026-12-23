import { gzipSync, strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { gunzipLimited } from '../src/io/gzip';
import { harness } from './helpers/tools';

describe('unpacking undo steps and History versions', () => {
  it('gives back what was packed, in one piece or many', () => {
    const small = strToU8('{"a":1}');
    expect(gunzipLimited(gzipSync(small))).toEqual(small);
    // A megabyte comes out in many pieces, put together in order.
    const big = Uint8Array.from({ length: 1_000_000 }, (_, i) => (i * 7919) % 251);
    expect(gunzipLimited(gzipSync(big))).toEqual(big);
  });

  it('refuses something that unpacks past the limit, without unpacking it all', () => {
    // 20 MB of zeros packs to about 20 KB: the kind of thing a hostile file could hold.
    const bomb = gzipSync(new Uint8Array(20_000_000), { level: 1 });
    expect(bomb.length).toBeLessThan(200_000);
    expect(() => gunzipLimited(bomb, 1_000_000)).toThrow(/unpacks to more than 1 MB/);
  });

  it('an undo step that cannot be read is reported in the status bar, not thrown', () => {
    const h = harness();
    h.controller.history.load([
      { label: 'Push/Pull', snapshot: { saved: true, snapshot: () => { throw new Error('it unpacks to more than 500 MB'); }, text: () => '' } },
    ]);
    expect(() => h.controller.undo()).not.toThrow();
    expect(h.controller.error).toMatch(/That undo step could not be read.*unpacks to more than 500 MB.*The design is as it was/);
    expect(h.controller.history.undoLabel).toBeNull();
  });
});
