import { tr } from './index';

/** Counted things in lists: "3 faces, 1 edge". Whole phrases, as languages count differently. */
const COUNTED = {
  face: (n: number) => tr('{n|# face|# faces}', { n }),
  edge: (n: number) => tr('{n|# edge|# edges}', { n }),
  line: (n: number) => tr('{n|# line|# lines}', { n }),
  point: (n: number) => tr('{n|# point|# points}', { n }),
  group: (n: number) => tr('{n|# group|# groups}', { n }),
  guide: (n: number) => tr('{n|# guide|# guides}', { n }),
  label: (n: number) => tr('{n|# label|# labels}', { n }),
  tag: (n: number) => tr('{n|# tag|# tags}', { n }),
  surface: (n: number) => tr('{n|# curved surface|# curved surfaces}', { n }),
  section: (n: number) => tr('{n|# section plane|# section planes}', { n }),
  shell: (n: number) => tr('{n|# shell|# shells}', { n }),
  throughHole: (n: number) => tr('{n|# through-hole|# through-holes}', { n }),
  openEdge: (n: number) => tr('{n|# open edge|# open edges}', { n }),
  zeroFace: (n: number) => tr('{n|# zero-area face|# zero-area faces}', { n }),
  design: (n: number) => tr('{n|# design|# designs}', { n }),
  folder: (n: number) => tr('{n|# folder|# folders}', { n }),
};

/** "3 faces"; empty for none. */
export const counted = (n: number | undefined, what: keyof typeof COUNTED): string => (n ? COUNTED[what](n) : '');

/** The axes' names inside a sentence, by index (X, Y, Z). */
export const axisName = (i: number): string => [tr('red'), tr('green'), tr('blue')][i];
