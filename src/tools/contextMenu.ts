import { hiddenTotal, type ToolController } from './ToolController';

/** One line of the right-click menu: a command, a submenu, or a separator. */
export type MenuEntry =
  | { label: string; run?: () => void; disabled?: boolean; shortcut?: string; items?: MenuEntry[] }
  | 'separator';

/** What the menu needs from the app (things the controller cannot do on its own). */
export interface MenuHost {
  entityInfo(): void;
  /** Merge Shapes: asks whether to unify solids or keep them as one group, then merges. */
  mergeShapes(): void;
  /** Whether hidden lines are drawn dashed (so they can be picked), and switching that. */
  hiddenLines?: { shown: boolean; toggle(): void };
}

/**
 * The right-click menu for the current selection (already updated to what was right-clicked).
 * Entries that do not apply are shown greyed out, so the menu keeps its shape.
 */
export function contextMenuItems(c: ToolController, host: MenuHost): MenuEntry[] {
  const sel = c.selection;
  const { doc } = c;
  const geometry = sel.faces.size + sel.edges.size;
  const anything = sel.size > 0;
  const groups = sel.groups.size;
  const hidden = c.hiddenCount();
  const shapes = geometry + groups > 0;

  const entries: MenuEntry[] = [
    { label: 'Entity Info', run: () => host.entityInfo() },
    { label: 'Erase', run: () => c.deleteSelection(), disabled: !anything, shortcut: 'Delete' },
    { label: 'Hide', run: () => c.hideSelection(), disabled: !c.canHide(), shortcut: 'Ctrl+H' },
    { label: 'Hide Others', run: () => c.hideOthers(), disabled: !anything },
  ];
  if (c.canUnhide()) entries.push({ label: 'Unhide', run: () => c.unhideSelection(), shortcut: 'Ctrl+H' });
  if (c.isolatedSet !== null) entries.push({ label: 'Show Others', run: () => c.showOthers() });
  if (c.hideSets().length) entries.push({ label: 'Unhide Last', run: () => c.unhideLast(), shortcut: 'Ctrl+Alt+H' });
  if (hiddenTotal(hidden) > 0) entries.push({ label: c.editingName === null ? 'Unhide All' : 'Unhide All in Group', run: () => c.unhideAll(), shortcut: 'Ctrl+Shift+H' });
  const lines = host.hiddenLines;
  if (lines && hidden.lines + hidden.faces + hidden.labels > 0) entries.push({ label: lines.shown ? '✓ Show Hidden' : 'Show Hidden', run: () => lines.toggle() });
  entries.push('separator');

  if (groups === 1 && geometry === 0) {
    const [id] = sel.groups;
    entries.push({ label: doc.groups.get(id)?.component ? 'Edit Component' : 'Edit Group', run: () => c.enterGroup(id) });
  }
  if (doc.editing !== null) entries.push({ label: doc.groups.instanceOf(doc.editing) ? 'Close Component' : 'Close Group', run: () => c.exitGroup(), shortcut: 'Esc' });
  entries.push(
    { label: 'Explode', run: () => c.explodeSelection(), disabled: groups === 0 },
    { label: 'Make Group', run: () => c.makeGroup(), disabled: !shapes, shortcut: 'Ctrl+G' },
    { label: 'Make Component', run: () => c.makeComponent(), disabled: !shapes || (geometry === 0 && groups === 1 && !!doc.groups.get([...sel.groups][0])?.component) },
    ...(c.canMakeUnique() ? [{ label: 'Make Unique', run: () => c.makeUnique() }] : []),
    // Merge and Intersect are clickable whenever two or more things are selected, so they can say
    // why when they cannot. Subtract asks for two clicks (the shape to keep, then the one to cut away).
    {
      label: 'Shapes',
      items: [
        { label: 'Merge Shapes…', run: () => host.mergeShapes(), disabled: sel.faces.size + groups < 2 },
        { label: 'Subtract', run: () => c.setTool('subtract'), shortcut: 'X' },
        { label: 'Intersect', run: () => c.intersectSelection(), disabled: sel.faces.size + groups < 2 },
        { label: 'Make Separate Solid', run: () => c.separateSelection(), disabled: sel.faces.size === 0 },
      ],
    },
    'separator',
    {
      label: 'Select',
      items: [
        { label: 'Bounding Edges', run: () => c.selectBoundingEdges(), disabled: sel.faces.size === 0 },
        { label: 'Connected Faces', run: () => c.selectConnectedFaces(), disabled: geometry === 0 },
        { label: 'All Connected', run: () => c.selectAllConnected(), disabled: geometry === 0 },
        { label: 'All with Same Material', run: () => c.selectSameMaterial(), disabled: sel.faces.size === 0 },
        'separator',
        { label: 'Select All', run: () => c.selectAll() },
        { label: 'Select None', run: () => sel.clear(), disabled: !anything },
      ],
    },
    'separator',
    { label: 'Reverse Faces', run: () => c.reverseSelectedFaces(), disabled: sel.faces.size === 0 },
    {
      label: 'Flip Along',
      disabled: !shapes,
      items: [
        { label: 'Red Direction', run: () => c.flipSelection(0) },
        { label: 'Green Direction', run: () => c.flipSelection(1) },
        { label: 'Blue Direction', run: () => c.flipSelection(2) },
      ],
    },
    { label: 'Soften Edges', run: () => c.softenSelection(true), disabled: !c.canSoften() },
    { label: 'Unsoften Edges', run: () => c.softenSelection(false), disabled: !c.canSoften() },
    { label: 'Zoom Selection', run: () => c.zoomSelection(), disabled: !anything },
  );
  const sections = doc.sections;
  if (sections.items.size) {
    entries.push('separator', {
      label: 'Section',
      items: [
        { label: sections.active === null ? 'Turn Cut On' : 'Turn Cut Off', run: () => c.toggleSectionCut() },
        { label: 'Reverse Cut', run: () => c.reverseSection() },
        ...(sections.items.size > 1 ? [{ label: 'Next Section', run: () => c.nextSection() }] : []),
        { label: sections.visible ? 'Hide Section Planes' : 'Show Section Planes', run: () => c.toggleSectionPlanes() },
        'separator',
        { label: 'Delete Section Plane', run: () => c.deleteSection() },
      ],
    });
  }
  return entries;
}
