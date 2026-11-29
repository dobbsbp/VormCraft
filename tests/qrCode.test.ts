import { describe, expect, it } from 'vitest';
import { QR_MAX_BYTES, qrMatrix, qrSvg } from '../src/app/qrCode';

/** FNV-1a of the rows as 0/1 text: a short fingerprint of a whole code. */
function fingerprint(m: boolean[][]): string {
  let h = 0x811c9dc5;
  for (const c of m.map((row) => row.map((d) => (d ? '1' : '0')).join('')).join('\n')) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
}

const picture = (m: boolean[][]) => m.map((row) => row.map((d) => (d ? '#' : '.')).join(''));

describe('QR codes', () => {
  // Made with the `qrcode` npm package (1.5.4, byte mode, level M, the mask given), which all
  // 56 cases tried (versions 1 to 10, every mask) matched module for module.
  it('draws google.com/device exactly as another encoder does', () => {
    expect(picture(qrMatrix('https://www.google.com/device', 2))).toEqual([
      '#######..#..#..#####..#######',
      '#.....#...#.#....#..#.#.....#',
      '#.###.#.#..#..#.#...#.#.###.#',
      '#.###.#.#.#.#...##.#..#.###.#',
      '#.###.#.###..###..###.#.###.#',
      '#.....#.#...#####...#.#.....#',
      '#######.#.#.#.#.#.#.#.#######',
      '........######.#..###........',
      '#.#####...###.##.#.#..#####..',
      '###.....##.##..##.#######...#',
      '.##.###..##.#.......#........',
      '..#.....##..#.#.#..#..##.#.#.',
      '......#.#..##...##.......##..',
      '#.#..#..##.#.###...####.#...#',
      '##...##..#...#####....##.##..',
      '#....#.#....##.#..###.###..#.',
      '.######...##..##.#.#...#.##..',
      '#..#...#.#.##..#####.####.#.#',
      '#.....#..####.....#.#.##..#..',
      '#......###..#.#.#...#.###..#.',
      '#.##.#####......##..#####.###',
      '........##.#.###..#.#...#####',
      '#######..##.#########.#.###..',
      '#.....#.#..#.#.#...##...#....',
      '#.###.#.##....##.#..#####.#.#',
      '#.###.#.#....#.##.#....#.##..',
      '#.###.#.#..##.#....#########.',
      '#.....#......#..#...#..#.#.#.',
      '#######.#.##..#...##..#####..',
    ]);
  });

  it('matches the other encoder for longer text, UTF-8 and the version information', () => {
    expect(fingerprint(qrMatrix('y'.repeat(100), 5))).toBe('82d92f8c');
    expect(fingerprint(qrMatrix('Hello, wereld! ✓ ünïcode', 6))).toBe('716a663b');
    const largest = qrMatrix('z'.repeat(QR_MAX_BYTES), 1);
    expect(largest).toHaveLength(57); // version 10
    expect(fingerprint(largest)).toBe('5a1cf334');
  });

  it('picks the smallest version, and refuses text too long for version 10', () => {
    expect(qrMatrix('A')).toHaveLength(21);
    expect(qrMatrix('x'.repeat(14))).toHaveLength(21);
    expect(qrMatrix('x'.repeat(15))).toHaveLength(25);
    expect(() => qrMatrix('z'.repeat(QR_MAX_BYTES + 1))).toThrow(/Too long/);
  });

  it('chooses a mask by itself and draws an SVG with a white margin', () => {
    const svg = qrSvg('https://www.google.com/device', 'QR code for "google.com/device"');
    expect(svg).toMatch(/^<svg [^>]*viewBox="0 0 37 37"/);
    expect(svg).toContain('aria-label="QR code for &quot;google.com/device&quot;"');
    expect(svg).toContain('<rect width="37" height="37" fill="#fff"/>');
    // The top-left finder's corner module sits inside the 4-module margin.
    expect(svg).toContain('M4 4h1v1h-1z');
  });
});
