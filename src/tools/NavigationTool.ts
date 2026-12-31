import type { Preview, Tool } from './types';
import { tr } from '../i18n';

export type NavigationMode = 'orbit' | 'pan' | 'zoom';

const HINTS: Record<NavigationMode, string> = {
  orbit: tr('Drag to orbit around the point under the cursor. Space returns to Select.'),
  pan: tr('Drag to pan. Space returns to Select.'),
  zoom: tr('Drag up to zoom in, down to zoom out (toward where you pressed). Space returns to Select.'),
};

/**
 * Orbit / Pan / Zoom as tools (O, H, Z): the left mouse button navigates like the middle button.
 * They never touch the model; the viewport does the camera work while one of them is active.
 */
export class NavigationTool implements Tool {
  readonly name: string;

  constructor(readonly id: NavigationMode) {
    this.name = { orbit: tr('Orbit'), pan: tr('Pan'), zoom: tr('Zoom') }[id];
  }

  hint(): string {
    return HINTS[this.id];
  }

  vcbLabel(): string {
    return '';
  }

  vcbValue(): string {
    return '';
  }

  inference() {
    return {};
  }

  pointerMove(): void {}

  pointerDown(): void {}

  typed(): void {
    throw new Error(tr('{name} has no typed input', { name: this.name }));
  }

  cancel(): void {}

  reset(): void {}

  preview(): Preview {
    return {};
  }
}
