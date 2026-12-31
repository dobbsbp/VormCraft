import type { SnapKind } from '../tools/types';
import { tr } from '../i18n';

/** Viewport colours (our own palette; front faces warm white, back faces blue-grey as a cue). */
export const THEME = {
  background: 0xd8dadd,
  faceFront: 0xf4f2ee,
  faceBack: 0x9fabc0,
  edge: 0x1d1f23,
  hover: 0x2f6fe4,
  select: 0x1f5fd6,
  preview: 0x23262b,
  guide: 0x4d5562,
  axisX: 0xd63a3a,
  axisY: 0x2e9b45,
  axisZ: 0x3550d0,
  parallel: 0xc026d3,
  scaleBox: 0xe0b000,
  /** Section planes: the active one, others, the cut lines and the filled cut. */
  section: 0xe0702a,
  sectionIdle: 0x8a8f99,
  sectionCut: 0x111214,
  sectionFill: 0x5b6070,
} as const;

/** Tooltip text for the snap cue. */
export const SNAP_LABELS: Partial<Record<SnapKind, string>> = {
  endpoint: tr('Endpoint'),
  origin: tr('Origin'),
  midpoint: tr('Midpoint'),
  centre: tr('Centre'),
  onEdge: tr('On Edge'),
  onFace: tr('On Face'),
  guidePoint: tr('Guide Point'),
  guideIntersection: tr('Intersection'),
  onGuide: tr('On Guide'),
  parallel: tr('Parallel to Edge'),
  perpendicular: tr('Perpendicular to Edge'),
};
