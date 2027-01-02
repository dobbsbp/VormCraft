import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { WRITE_ZIPPED } from '../io/fileFormat';
import { distance, initBooleanKernel } from '../core';
import { Document } from '../doc/Document';
import { hiddenSummary, hiddenTotal, ToolController, type HideSet } from '../tools/ToolController';
import type { ToolId } from '../tools/types';
import type { StandardView } from '../view/navigation';
import { Viewer } from '../view/Viewer';
import { FileCommands } from './fileCommands';
import { choiceDialog, confirmDialog, messageDialog, promptDialog } from './dialogs';
import { formatLength } from '../tools/units';
import { createFileHost, isTauri } from './files';
import { ICONS } from './icons';
import type { Command } from './commands';
import { bindingFor, KEY_BINDINGS, withShortcut } from './keymap';
import { MaterialsPanel } from './materialsPanel';
import { ScenePlayer } from './scenePlayer';
import { ScenesPanel } from './scenesPanel';
import { ComponentsPanel } from './componentsPanel';
import { TagsPanel } from './tagsPanel';
import { LibraryPanel } from './libraryPanel';
import { showText3DDialog, text3dPlaceable } from './text3dDialog';
import { ContextMenu } from './contextMenuView';
import { choosePaletteTools, moveTool, orderTools, readPaletteChoice, showTool, type PaletteChoice } from './toolOrder';
import { showCustomiseToolsDialog } from './customiseToolsDialog';
import type { MenuEntry } from '../tools/contextMenu';
import { EntityInfoPanel } from './entityInfoPanel';
import { contextMenuItems } from '../tools/contextMenu';
import { createBackupStore } from './backups';
import { HistoryPanel } from './historyPanel';
import { LANGUAGES } from '../i18n/languages';
import { betaNotice, languageChoices, restart, showTranslationHelp } from './language';
import { helpMenu, LINKS, openLink, showShortcuts } from './help';
import { Lifecycle } from './lifecycle';
import type { FaceStyle } from '../doc/Scenes';
import { SearchBox } from './searchBox';
import { showSupport } from './supportDialog';
import { DriveCommands } from './drive/driveCommands';
import { toolCursor } from './toolCursors';
import { ViewerMode } from './viewerMode';
import { defaultUnits, rememberDefaultUnits, showUnitsDialog } from './unitsDialog';
import { deviceBackdrop, rememberBackdrop, showBackdropDialog } from './backdropDialog';
import { DEFAULT_BACKDROP } from '../doc/Backdrop';
import { startingSun } from '../doc/Sun';
import { UNIT_CHOICES } from '../doc/Units';
import { isUntitled, language, locale, tr } from '../i18n';

const NAV_HINT = tr('Orbit: middle-drag · Pan: right-drag · Re-centre: double middle-click · Zoom: wheel · Lock axis: arrow keys');

/** Palette order (pairs per row, like the reference layout). Shortcuts come from the keymap. */
const TOOLS: { id: ToolId; icon: string; label: string; keywords?: string[] }[] = [
  { id: 'select', icon: ICONS.select, label: tr('Select') },
  { id: 'lasso', icon: ICONS.lasso, label: tr('Lasso Select') },
  { id: 'eraser', icon: ICONS.eraser, label: tr('Eraser') },
  { id: 'line', icon: ICONS.line, label: tr('Line') },
  { id: 'rectangle', icon: ICONS.rectangle, label: tr('Rectangle') },
  { id: 'rectangle3', icon: ICONS.rectangle3, label: tr('Rotated Rectangle') },
  { id: 'circle', icon: ICONS.circle, label: tr('Circle') },
  { id: 'polygon', icon: ICONS.polygon, label: tr('Polygon') },
  { id: 'arc', icon: ICONS.arc, label: tr('Arc (centre)') },
  { id: 'arc2', icon: ICONS.arc2, label: tr('2-Point Arc') },
  { id: 'arc3', icon: ICONS.arc3, label: tr('3-Point Arc') },
  { id: 'pie', icon: ICONS.pie, label: tr('Pie') },
  { id: 'pushpull', icon: ICONS.pushpull, label: tr('Push/Pull') },
  { id: 'offset', icon: ICONS.offset, label: tr('Offset') },
  { id: 'followMe', icon: ICONS.followMe, label: tr('Follow Me') },
  { id: 'subtract', icon: ICONS.subtract, label: tr('Subtract'), keywords: ['shapes', 'cut', 'cut away', 'difference', 'hole', 'minus', 'remove', 'boolean', 'solid'] },
  { id: 'paint', icon: ICONS.paint, label: tr('Paint Bucket') },
  { id: 'move', icon: ICONS.move, label: tr('Move') },
  { id: 'rotate', icon: ICONS.rotate, label: tr('Rotate') },
  { id: 'scale', icon: ICONS.scale, label: tr('Scale') },
  { id: 'tape', icon: ICONS.tape, label: tr('Tape Measure') },
  { id: 'text', icon: ICONS.text, label: tr('Text') },
  { id: 'text3d', icon: ICONS.text3d, label: tr('3D Text') },
  { id: 'dimension', icon: ICONS.dimension, label: tr('Dimension') },
  { id: 'section', icon: ICONS.section, label: tr('Section Plane') },
  { id: 'wall', icon: ICONS.wall, label: tr('Wall') },
  { id: 'orbit', icon: ICONS.orbit, label: tr('Orbit') },
  { id: 'pan', icon: ICONS.pan, label: tr('Pan') },
  { id: 'zoom', icon: ICONS.zoom, label: tr('Zoom') },
  { id: 'zoomWindow', icon: ICONS.zoomWindow, label: tr('Zoom Window') },
];

async function start(): Promise<void> {
  await initBooleanKernel({ wasmUrl });
  const doc = new Document();
  doc.units = defaultUnits();
  const viewer = new Viewer(document.getElementById('viewport')!, doc);
  viewer.setDisplayStyle(deviceBackdrop());
  const controller = new ToolController(doc, () => viewer.projector());
  // Settings, autosave, recovery and updates (Lifecycle), and the file commands that use them.
  let lifecycle!: Lifecycle;
  const backups = await createBackupStore(() => lifecycle.settings.backupFolder);
  lifecycle = new Lifecycle(controller, viewer, backups);
  const files: FileCommands = new FileCommands(await createFileHost(), controller, {
    settings: () => lifecycle.settings,
    autosave: lifecycle.autosave,
    onNewerFile: () => void lifecycle.checkForUpdates(),
    chooseUnits: async () => {
      const units = await showUnitsDialog(tr('New design'), defaultUnits(), tr('Create'), tr('Lengths are shown in these units, and a number typed without a unit means them. You can change them later: click the design’s name next to the logo.'));
      if (units) rememberDefaultUnits(units);
      return units;
    },
    chooseSaveTarget: () => chooseSaveTarget(files.name, files.native),
  });
  /** Design Properties: the design's units (clicking its name, the units button, Search). */
  const designProperties = async () => {
    const actions = savedActions().map((e) => ({ label: e.label, run: e.run }));
    const units = await showUnitsDialog(tr('Design properties'), doc.units, 'OK', tr('Lengths are shown in these units, and a number typed without a unit means them. Changing them does not change the size of anything.'), { text: files.whereText(), actions });
    if (units) controller.setUnits(units);
  };
  /** Show where the design is saved: its folder (desktop), or its folder in Google Drive. */
  const showSaved = () => {
    const place = files.where().kind;
    if (place === 'computer') void files.reveal();
    else if (place === 'drive') drive?.showFolder();
    else controller.notify(files.whereText());
  };
  /** What Show in folder is called for where the design is saved (null: nothing to show). */
  const showSavedLabel = (): string | null => {
    const place = files.where().kind;
    if (place === 'computer') return tr('Show in Folder');
    if (place === 'drive' && drive?.session.connected) return tr('Open Folder in Google Drive');
    return null;
  };
  /** Saving it somewhere else (and showing where it is), for the Save menu and Design Properties. */
  const savedActions = (): { label: string; run: () => void; shortcut?: string }[] => {
    const inDrive = files.where().kind === 'drive';
    const show = showSavedLabel();
    return [
      ...(show ? [{ label: show, run: showSaved }] : []),
      { label: files.native ? tr('Save As on This Computer…') : tr('Download to This Device'), shortcut: inDrive ? undefined : 'Ctrl+Shift+S', run: () => void files.save(true) },
      ...(drive ? [{ label: inDrive ? tr('Save as a New File in Google Drive…') : tr('Save to Google Drive…'), shortcut: inDrive ? 'Ctrl+Shift+S' : undefined, run: () => void drive?.saveAs() }] : []),
    ];
  };
  /** The Save button's menu: where the design is, Save, saving it elsewhere, a copy to send. */
  const saveMenu = (): MenuEntry[] => {
    const place = files.where().kind;
    const save = place === 'drive' ? tr('Save to Google Drive') : place === 'computer' ? tr('Save to This Computer') : place === 'device' ? tr('Save (Downloads a New Copy)') : tr('Save…');
    return [
      { label: files.whereText(), disabled: true },
      'separator',
      { label: save, shortcut: 'Ctrl+S', run: () => void files.save() },
      ...savedActions(),
      'separator',
      { label: tr('Save a Copy Without History…'), run: () => void files.saveCopyWithoutHistory() },
    ];
  };
  lifecycle.attach(files);
  // Google Drive (unless switched off: see DriveCommands.available). Switching it on or off in
  // Settings takes effect at once (syncDrive).
  const newDrive = () => new DriveCommands(files, controller, () => lifecycle.settings);
  let drive = (await DriveCommands.available()) ? newDrive() : null;
  const materials = new MaterialsPanel(document.getElementById('materials-panel')!, controller, () => setTool('paint'));
  controller.sceneView = viewer;
  const player = new ScenePlayer(controller);
  const scenes = new ScenesPanel(document.getElementById('scenes-panel')!, controller, player);
  player.onChange = () => update();
  const info = new EntityInfoPanel(document.getElementById('info-panel')!, controller, (id) => {
    togglePanel('components', true);
    components.show(id);
  });
  const components = new ComponentsPanel(document.getElementById('components-panel')!, controller);
  const tags = new TagsPanel(document.getElementById('tags-panel')!, controller);
  const library = new LibraryPanel(document.getElementById('library-panel')!, controller, () => files.openDesignFile());
  const history = new HistoryPanel(
    document.getElementById('history-panel')!,
    controller,
    () => lifecycle.settings.history,
    (id) => controller.restoreVersion(id, lifecycle.historyLimit),
  );
  const menu = new ContextMenu();
  menu.onDone = () => update();
  // Development builds point out any change that breaks a solid (tests refuse such changes).
  if (import.meta.env.DEV) controller.onSolidsWorse = (label, problem) => console.warn(`[VormCraft] ${label} ${problem}`);
  // And any change that alters a model without marking it changed (stale drawings, stale undo).
  if (import.meta.env.DEV) controller.onUnmarkedChange = (label, problem) => console.warn(`[VormCraft] ${label} ${problem}`);
  if (import.meta.env.DEV) Object.assign(window, { __app: { doc, viewer, controller, files, materials, scenes, player, history, lifecycle } });

  const hint = document.getElementById('status-hint')!;
  const nav = document.getElementById('status-hover')!;
  const vcb = document.getElementById('measurements') as HTMLInputElement;
  const vcbLabel = document.getElementById('measurements-label')!;
  const unitsButton = document.getElementById('units-button')!;
  unitsButton.addEventListener('click', () => void designProperties());
  // Tips for the tool in use (Follow Me's spirals), when it has some.
  const tipsButton = document.getElementById('status-tips')!;
  tipsButton.addEventListener('click', () => {
    const tips = controller.tool.tips?.();
    if (tips) void messageDialog(tips.title, tips.text);
  });
  const contextBadge = document.getElementById('context-badge')!;
  contextBadge.addEventListener('click', () => controller.exitGroup());
  const autosaved = document.getElementById('status-saved')!;
  // Shown with "Saved to …" while that message is in the status bar: opens the folder.
  const revealButton = document.getElementById('status-reveal') as HTMLButtonElement;
  revealButton.addEventListener('click', () => {
    showSaved();
    revealButton.blur();
  });
  // Shown only while something is hidden, so hidden lines and groups are never lost from sight:
  // how much is hidden, Show (hidden lines dashed, to pick and unhide one by one), Unhide all.
  const hiddenBar = document.getElementById('status-hidden')!;
  // What is hidden: a button listing each Hide to bring back on its own, Show (hidden things
  // faded, to pick a few), Show Others (after Hide Others) and Unhide all.
  const hiddenLabel = Object.assign(document.createElement('button'), { type: 'button', className: 'hidden-sets', title: tr('What is hidden: choose a Hide to bring back just that') });
  const showHiddenButton = Object.assign(document.createElement('button'), { type: 'button' });
  const showOthersButton = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('Show others'), title: tr('Bring back what Hide Others hid') });
  const unhideButton = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('Unhide all') });
  hiddenBar.append(hiddenLabel, showHiddenButton, showOthersButton, unhideButton);
  const hiddenLines = {
    get shown() {
      return controller.showHidden;
    },
    toggle: () => {
      controller.showHidden = !controller.showHidden;
      update();
    },
  };
  showHiddenButton.addEventListener('click', hiddenLines.toggle);
  showOthersButton.addEventListener('click', () => controller.showOthers());
  unhideButton.addEventListener('click', () => controller.unhideAll());
  hiddenLabel.addEventListener('click', () => {
    const r = hiddenLabel.getBoundingClientRect();
    menu.open(hiddenMenu(controller, hiddenLines), r.left - 2, r.top - 2);
  });
  // While looking at an earlier version: what it is, Restore, Back to now.
  const previewBar = document.getElementById('preview-bar')!;
  const previewText = document.createElement('span');
  const restoreButton = Object.assign(document.createElement('button'), { type: 'button', className: 'primary', textContent: tr('Restore this version') });
  const backButton = Object.assign(document.createElement('button'), { type: 'button', textContent: tr('Back to now') });
  restoreButton.addEventListener('click', () => controller.previewing && controller.restoreVersion(controller.previewing.id, lifecycle.historyLimit));
  backButton.addEventListener('click', () => controller.endPreview());
  previewBar.append(previewText, restoreButton, backButton);
  viewer.onGraphicsReset = (state) => controller.notify(state === 'lost' ? tr('The graphics driver reset: redrawing…') : tr('Graphics restored'));
  nav.textContent = NAV_HINT;

  /** Text being typed into the Measurements box, or null when it shows the tool's value. */
  let typing: string | null = null;
  const toolButtons = new Map<ToolId, HTMLButtonElement>();
  let undoButton: HTMLButtonElement | undefined;
  let redoButton: HTMLButtonElement | undefined;
  let materialsButton: HTMLButtonElement | undefined;
  let driveButton: HTMLButtonElement | null = null;
  let viewButtons: ViewButtons | undefined;
  const tabs = document.getElementById('scene-tabs')!;
  let tabsShown = '';
  /** The quick-access tabs along the top of the viewport, one per scene. */
  const renderTabs = () => {
    const items = controller.doc.scenes.items;
    const key = JSON.stringify([items.map((s) => [s.id, s.name]), controller.currentScene]);
    if (key === tabsShown) return;
    tabsShown = key;
    tabs.hidden = items.length === 0;
    tabs.replaceChildren(
      ...items.map((s) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'scene-tab';
        b.textContent = s.name;
        b.title = tr('Go to {name} (Page Up / Page Down step through scenes)', { name: s.name });
        b.setAttribute('aria-pressed', String(s.id === controller.currentScene));
        b.addEventListener('click', () => {
          player.stop();
          controller.goToScene(s.id);
          b.blur();
        });
        return b;
      }),
    );
  };

  let shownTitle = '';
  let shownName = '';
  const updateTitle = async () => {
    const viewing = controller.previewing ? controller.doc.versions.get(controller.previewing.id) : undefined;
    const title = files.title(viewing ? new Date(viewing.time).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' }) : undefined);
    // The name in the top bar, with where it is saved (a computer or a cloud, and the path in its tooltip).
    const docName = document.querySelector<HTMLElement>('.toolbar .doc-name');
    const place = files.where().kind;
    const shown = `${place}|${files.whereText()}|${files.name}|${controller.dirty}`;
    if (docName && shown !== shownName) {
      shownName = shown;
      const icon = place === 'drive' ? ICONS.cloud : place === 'nowhere' ? '' : ICONS.computer;
      docName.innerHTML = icon ? `<span class="doc-where">${icon}</span>` : '';
      docName.append(`${files.name}${controller.dirty ? ' •' : ''}`);
      docName.title = tr('{extra}\n{extra2}\nClick for Design Properties (units, where it is saved)', { extra: controller.dirty ? tr('{name} (changes not saved)', { name: files.name }) : files.name, extra2: place === 'nowhere' ? tr('Not saved yet') : tr('Saved in {whereText}', { whereText: files.whereText() }) });
      refitToolbar(); // a longer name may need more room
    }
    if (title === shownTitle) return;
    shownTitle = title;
    document.title = title;
    if (isTauri()) {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().setTitle(title);
    }
  };
  files.onTitleChange = () => void updateTitle();

  const update = () => {
    const tool = controller.tool;
    hint.textContent = controller.hint();
    hint.classList.toggle('is-error', controller.error !== null);
    vcbLabel.textContent = tool.vcbLabel() || tr('Measurements');
    const tips = tool.tips?.();
    tipsButton.hidden = !tips;
    tipsButton.textContent = tips?.label ?? '';
    const reveal = files.savedNotice !== null && controller.notice === files.savedNotice ? showSavedLabel() : null;
    revealButton.hidden = !reveal;
    revealButton.textContent = reveal ?? '';
    const unitChoice = UNIT_CHOICES.find((c) => c.unit === doc.units.unit)!;
    unitsButton.textContent = doc.units.unit === 'ftin' ? 'ft/in' : doc.units.unit;
    unitsButton.title = tr('Units: {label} (click to change)', { label: unitChoice.label });
    vcb.disabled = tool.vcbLabel() === '';
    if (typing === null) vcb.value = tool.vcbValue();
    for (const [id, b] of toolButtons) b.setAttribute('aria-pressed', String(id === tool.id));
    setToolCursor(tool.id, tool.copying?.() ?? false);
    materials.render();
    scenes.render();
    tags.render();
    components.render();
    info.render();
    history.render();
    const viewing = controller.previewing ? controller.doc.versions.get(controller.previewing.id) : undefined;
    previewBar.hidden = !viewing;
    if (viewing) previewText.textContent = tr('Looking at the version from {date} · {label} (read-only)', { date: new Date(viewing.time).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' }), label: viewing.label });
    const local = lifecycle.lastAutosave ? tr('Autosaved {toLocaleTimeString}', { toLocaleTimeString: new Date(lifecycle.lastAutosave).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) }) : '';
    drive?.changed();
    autosaved.textContent = [local, drive?.statusText() ?? ''].filter(Boolean).join(' · ');
    driveButton?.classList.toggle('attention', drive?.needsAttention ?? false);
    viewButtons?.history.setAttribute('aria-pressed', String(history.isOpen));
    renderTabs();
    if (viewButtons) {
      const style = viewer.displayStyle();
      const current = FACE_STYLES.find(([f]) => f === style.faces) ?? FACE_STYLES[0];
      setIcon(viewButtons.style, current[2] + MENU_CARET);
      viewButtons.style.title = tr('Style: {current} (click to change)', { current: current[1] });
      const [, viewName, viewIcon] = view.currentView();
      const nextName = STANDARD_VIEWS[(STANDARD_VIEWS.findIndex(([, n]) => n === viewName) + 1) % STANDARD_VIEWS.length][1];
      setIcon(viewButtons.views, viewIcon);
      viewButtons.views.title = tr('View: {viewName} (click for {nextName}; right-click for all views)', { viewName, nextName });
      setIcon(viewButtons.projection, viewer.projection === 'parallel' ? ICONS.parallel : ICONS.perspective);
      viewButtons.projection.title = viewer.projection === 'parallel' ? tr('Parallel projection (click for perspective)') : tr('Perspective (click for parallel projection)');
      viewButtons.scenes.setAttribute('aria-pressed', String(scenes.isOpen));
      viewButtons.components.setAttribute('aria-pressed', String(components.isOpen));
      viewButtons.tags.setAttribute('aria-pressed', String(tags.isOpen));
      viewButtons.library.setAttribute('aria-pressed', String(library.isOpen));
    }
    const editing = controller.editingName;
    contextBadge.hidden = editing === null;
    const hidden = controller.hiddenCount();
    hiddenBar.hidden = hiddenTotal(hidden) === 0;
    hiddenLabel.textContent = tr('{hiddenSummary} hidden ▾', { hiddenSummary: hiddenSummary(hidden) });
    // Nothing left to show: switch it off, so things hidden later are not drawn faded.
    const showable = hidden.lines + hidden.faces + hidden.labels;
    if (showable === 0) controller.showHidden = false;
    viewer.showHiddenLines = controller.showHidden;
    showHiddenButton.hidden = showable === 0;
    showHiddenButton.textContent = controller.showHidden ? tr('Stop showing') : tr('Show');
    showHiddenButton.title = controller.showHidden ? tr('Stop drawing hidden things') : tr('Draw hidden faces, lines and labels faded, so you can select a few and unhide them (Ctrl+H or right-click → Unhide)');
    showOthersButton.hidden = controller.isolatedSet === null;
    unhideButton.textContent = editing === null ? tr('Unhide all') : tr('Unhide all in group');
    unhideButton.title = editing === null ? tr('Show everything hidden again (Ctrl+Shift+H)') : tr('Show everything hidden in this group again (Ctrl+Shift+H); things hidden outside it stay hidden');
    if (editing !== null) contextBadge.textContent = tr('Editing {editing} · Close', { editing });
    materialsButton?.setAttribute('aria-pressed', String(materials.isOpen));
    viewer.leftDragNavigation = tool.id === 'orbit' || tool.id === 'pan' || tool.id === 'zoom' ? tool.id : null;
    const { undoLabel, redoLabel } = controller.history;
    if (undoButton) {
      undoButton.disabled = !undoLabel;
      undoButton.title = undoLabel ? tr('Undo {undoLabel} (Ctrl+Z)', { undoLabel }) : tr('Undo (Ctrl+Z)');
    }
    if (redoButton) {
      redoButton.disabled = !redoLabel;
      redoButton.title = redoLabel ? tr('Redo {redoLabel} (Ctrl+Y)', { redoLabel }) : tr('Redo (Ctrl+Y)');
    }
    void updateTitle();
    viewer.setOverlay({
      selectedFaces: controller.selection.faces,
      selectedEdges: controller.selection.edges,
      selectedPoints: controller.selection.points,
      selectedLabels: controller.selection.labels,
      selectedGuides: controller.selection.guides,
      selectedSections: controller.selection.sections,
      selectedGroups: controller.selection.groups,
      preview: controller.preview(),
      snap: ['select', 'lasso', 'zoomWindow', 'paint', 'followMe'].includes(tool.id) ? null : controller.snap,
    });
  };
  controller.onUpdate = update;
  controller.onModelChanged = () => viewer.refresh();
  controller.onZoomWindow = (from, to) => viewer.zoomWindow(from, to);
  controller.onZoomTo = (min, max) => viewer.zoomTo(min, max);
  controller.ask = (message) => confirmDialog(tr('Resize model'), message, tr('Resize'));

  viewer.onLabelClick = (id, shift) => {
    typing = null;
    controller.labelClicked(id, shift);
  };
  viewer.onLabelDrag = (id, ray, done) => controller.dragLabel(id, ray, done);
  viewer.onLabelDoubleClick = async (id) => {
    const l = doc.labels.items.get(id);
    if (!l) return;
    typing = null;
    const measured = l.end ? formatLength(distance(l.anchor, l.end)) : '';
    const text = l.end
      ? await promptDialog(tr('Dimension'), tr('Text to show (leave it empty for the measured length, {measured})', { measured }), l.text || measured, 'OK', true)
      : await promptDialog(tr('Label'), tr('Text'), l.text);
    if (text !== null) controller.setLabelText(id, text);
  };
  viewer.onLabelContextMenu = (id, [x, y]) => {
    typing = null;
    controller.labelContextPick(id);
    menu.open(contextMenuItems(controller, { entityInfo: showEntityInfo, mergeShapes, hiddenLines }), x, y);
  };
  viewer.onPointer = (kind, sample) => {
    if (kind === 'move') controller.pointerMove(sample);
    else if (kind === 'down') controller.pointerDown(sample);
    else if (kind === 'up') controller.pointerUp(sample);
    else controller.doubleClick(sample);
  };

  // One side panel at a time.
  const panels = { materials, scenes, tags, components, info, history, library };
  const togglePanel = (which: keyof typeof panels, open = !panels[which].isOpen) => {
    // The Materials window floats, so it stays open beside the side panels.
    if (which !== 'materials') for (const [k, p] of Object.entries(panels)) if (k !== which && k !== 'materials' && open) p.toggle(false);
    panels[which].toggle(open);
    update();
  };
  const setTool = (id: ToolId) => {
    typing = null;
    if (id === 'text3d') return void place3dText();
    if (id === 'paint' && !materials.isOpen) togglePanel('materials', true);
    controller.setTool(id);
  };
  /** 3D Text: ask for the text, then it follows the cursor like a Library item until placed. */
  const place3dText = async () => {
    const choice = await showText3DDialog();
    if (!choice) return;
    try {
      controller.place(text3dPlaceable(choice));
    } catch (err) {
      controller.notify(err instanceof Error ? err.message : String(err));
    }
  };
  const toggleMaterials = () => togglePanel('materials');
  const toggleScenes = () => togglePanel('scenes');
  const toggleTags = () => togglePanel('tags');
  const toggleComponents = () => togglePanel('components');
  const toggleLibrary = () => togglePanel('library');
  const showEntityInfo = () => togglePanel('info', true);
  const keep: KeepActions = {
    designProperties: () => void designProperties(),
    designWithAi: () => void library.designWithAi(),
    importAiDesign: () => void library.importAiDesign(),
    toggleHistory: () => togglePanel('history'),
    settings: () => void lifecycle.openSettings().then(() => syncDrive()),
    checkUpdates: () => void lifecycle.checkForUpdates(),
    about: () => void lifecycle.about(),
    saveCopy: () => void files.saveCopyWithoutHistory(),
    saveCopyForOlder: () => void files.saveCopyForOlder(),
    showSaved,
    saveMenu: (anchor) => {
      const r = anchor.getBoundingClientRect();
      menu.open(saveMenu(), r.left - 2, r.bottom);
    },
    exportMenu: (anchor) => {
      const r = anchor.getBoundingClientRect();
      menu.open(
        [
          { label: tr('STL (for 3D printing)'), run: () => void files.exportStl() },
          { label: tr('OBJ (for other 3D programs)'), run: () => void files.exportObj() },
        ],
        r.left - 2,
        r.bottom,
      );
    },
    language: (anchor) => {
      const r = anchor.getBoundingClientRect();
      menu.open(
        [
          ...languageChoices().map((l) => ({ label: `${l.code === language() ? '✓ ' : ''}${l.label}`, run: () => void lifecycle.switchLanguage(l.code) })),
          ...(language() === 'en' ? [] : ['separator' as const, { label: tr('Improve This Translation…'), run: () => void showTranslationHelp() }]),
        ],
        r.left - 2,
        r.bottom,
      );
    },
    help: (anchor) => {
      const r = anchor.getBoundingClientRect();
      menu.open(helpMenu({ checkForUpdates: keep.checkUpdates, about: keep.about, support: showSupport, translation: language() === 'en' ? null : () => void showTranslationHelp() }), r.left - 2, r.bottom);
    },
    get drive() {
      return drive;
    },
    driveMenu: (anchor) => {
      if (!drive) return;
      const r = anchor.getBoundingClientRect();
      menu.open(drive.menu(), r.left - 2, r.bottom);
    },
  };

  // Right-click: select what is under the cursor (unless already selected), then the menu.
  viewer.onContextMenu = (sample, [x, y]) => {
    typing = null;
    player.stop();
    controller.contextPick(sample);
    menu.open(contextMenuItems(controller, { entityInfo: showEntityInfo, mergeShapes, hiddenLines }), x, y);
  };
  // Merge Shapes: flat faces merge at once; separate solids ask how to join them.
  const mergeShapes = async () => {
    const plan = controller.mergeShapesPlan();
    if ('kind' in plan && plan.kind === 'solids') {
      const choice = await choiceDialog(
        tr('Merge shapes'),
        tr('You selected {count} separate solids.\n\nUnify: join them into one solid. Where they overlap or touch, the faces inside are removed.\n\nKeep shapes: leave every solid as it is and put them together in one group.{extra}', { count: plan.count, extra: plan.flatLeft ? tr('\n\n{flatLeft|A flat face is|# flat faces are} selected too (such as the circle left inside a Follow Me ring). Unify leaves {flatLeft|it|them} as {flatLeft|it is|they are}.', { flatLeft: plan.flatLeft }) : '' }),
        [
          { label: tr('Keep shapes'), value: 'group' },
          { label: tr('Unify'), value: 'unify' },
        ],
      );
      if (choice) controller.mergeShapes(choice);
    } else controller.mergeShapes('unify');
  };
  // The Shapes button's menu. Merge and Intersect use the selection; Subtract asks for two clicks,
  // so it is always clear which shape is kept and which is cut away.
  const shapesMenu = (anchor: HTMLElement) => {
    const r = anchor.getBoundingClientRect();
    menu.open(
      [
        { label: tr('Merge Shapes…'), run: () => void mergeShapes(), shortcut: tr('selected') },
        { label: tr('Subtract'), run: () => setTool('subtract'), shortcut: 'X' },
        { label: tr('Intersect'), run: () => controller.intersectSelection(), shortcut: tr('selected') },
        { label: tr('Make Separate Solid'), run: () => controller.separateSelection(), shortcut: tr('a face') },
      ],
      r.left - 2,
      r.bottom,
    );
  };
  // The standard view the Views button last went to; its next click goes on to the one after.
  let standardView = 0;
  const view: ViewActions = {
    goToView: (v) => {
      standardView = Math.max(0, STANDARD_VIEWS.findIndex(([s]) => s === v));
      viewer.setView(v);
      update();
    },
    nextView: () => view.goToView(STANDARD_VIEWS[(standardView + 1) % STANDARD_VIEWS.length][0]),
    currentView: () => STANDARD_VIEWS[standardView],
    setFaces: (faces) => {
      viewer.setDisplayStyle({ faces });
      update();
    },
    toggleProjection: () => {
      viewer.setProjection(viewer.projection === 'parallel' ? 'perspective' : 'parallel');
      controller.notify(viewer.projection === 'parallel' ? tr('Parallel projection') : tr('Perspective'));
    },
    chooseBackground: async () => {
      const style = viewer.displayStyle();
      const choice = await showBackdropDialog({ backdrop: style.backdrop ?? DEFAULT_BACKDROP, background: style.background }, (c) => viewer.setDisplayStyle(c));
      // This device's look from now on (a scene with its own sky and ground still shows its own).
      if (choice) rememberBackdrop(choice);
    },
    toggleShadows: () => controller.toggleShadows(),
    chooseSun: async () => {
      const { showSunDialog } = await import('./sunDialog');
      const sun = controller.doc.sun;
      const choice = await showSunDialog({ ...(sun ?? startingSun()), on: true }, (s) => viewer.previewSun(s));
      viewer.previewSun(null);
      if (choice) controller.setSun(choice);
    },
    toggleScenes,
    toggleTags,
    toggleComponents,
    viewsMenu: (anchor) => {
      const r = anchor.getBoundingClientRect();
      menu.open(
        STANDARD_VIEWS.map(([v, label], i) => ({ label: tr('{extra}{label} view', { extra: i === standardView ? '✓ ' : ' ', label }), run: () => view.goToView(v) })),
        r.left - 2,
        r.bottom,
      );
    },
    styleMenu: (anchor) => {
      const r = anchor.getBoundingClientRect();
      const current = viewer.displayStyle().faces;
      menu.open(
        [...FACE_STYLES.map(([f, label]) => ({ label: `${f === current ? '✓ ' : ' '}${label}`, run: () => view.setFaces(f) })), 'separator', { label: tr(' Sky and ground…'), run: () => void view.chooseBackground() }, { label: `${controller.doc.sun?.on ? '✓ ' : ' '}${tr('Shadows')}`, run: () => view.toggleShadows() }, { label: ` ${tr('Sun and shadows…')}`, run: () => void view.chooseSun() }],
        r.left - 2,
        r.bottom,
      );
    },
    toggleLibrary,
    toggleTools: () => toggleTools(),
    toggleTopBar: () => toggleTopBar(),
    togglePaletteSide: () => togglePaletteSide(),
    resetToolOrder: () => resetToolOrder(),
    customiseTools: () => palette.customise(),
    enterViewer: () => viewerMode.enter(),
    player,
  };
  // Any click in the viewport stops a running slideshow.
  document.getElementById('viewport')!.addEventListener('pointerdown', () => player.stop(), true);

  // Viewer mode (the eye): touch-friendly looking around, with the tools put away.
  const viewerMode = new ViewerMode(document.getElementById('viewport')!, {
    viewer,
    menu,
    open: () => void files.open(),
    driveShown: () => drive !== null,
    driveMenu: (anchor) => keep.driveMenu(anchor),
    onChange: (on) => {
      typing = null;
      if (on) {
        player.stop();
        menu.close();
        controller.setTool('select');
        controller.selection.clear();
        for (const p of Object.values(panels)) p.toggle(false);
      }
      update();
    },
  });
  const topBar = topBarToggle();
  const palette = buildPalette(toolButtons, setTool, menu, () => [{ label: topBar.hidden() ? tr('Show Top Bar') : tr('Hide Top Bar'), run: topBar.toggle }]);
  const toggleTools = palette.toggle;
  const toggleTopBar = () => topBar.toggle();
  const togglePaletteSide = () => palette.setSide(palette.side() === 'left' ? 'right' : 'left');
  const resetToolOrder = () => palette.resetOrder();
  if (palette.fresh.length) {
    const names = palette.fresh.map((id) => TOOLS.find((t) => t.id === id)!.label).join(', ');
    controller.notify(tr('New in this version: {names}. Find it under ⋯ (More tools) at the end of the tools to add it.', { names }));
  }
  const search = new SearchBox(document.getElementById('viewport')!, () => commandList(viewer, controller, files, setTool, toggleMaterials, view, showEntityInfo, keep, () => void mergeShapes()));
  ({ undoButton, redoButton, materialsButton, viewButtons, driveButton } = buildToolbar(viewer, controller, files, toggleMaterials, view, keep, shapesMenu));
  const syncDrive = async () => {
    const on = await DriveCommands.available();
    if (on && !drive) drive = newDrive();
    // Switched off: no more autosaved copies; the sign-in is kept for when it is switched on again.
    if (!on) {
      drive?.dispose();
      drive = null;
    }
    driveButton!.style.display = drive ? '' : 'none';
    refitToolbar();
    update();
  };

  const submitTyped = () => {
    const text = typing ?? vcb.value;
    typing = null;
    controller.typed(text);
    vcb.blur();
    update();
  };
  vcb.addEventListener('input', () => (typing = vcb.value));
  vcb.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submitTyped();
    else if (e.key === 'Escape') {
      typing = null;
      vcb.blur();
      update();
    }
    e.stopPropagation();
  });

  // Pressing Ctrl switches copy mode at once (Move, Rotate, Push/Pull), as in SketchUp, so the + on
  // the cursor shows straight away and clicking with Ctrl held copies. If another key follows while
  // it is held, it was a shortcut (Ctrl+Z...): the switch is quietly taken back.
  let ctrlSwitched = false;
  window.addEventListener('keyup', (e) => {
    if (e.key === 'Control') ctrlSwitched = false;
  });

  window.addEventListener('keydown', (e) => {
    // Typing or choosing in a field (a box, a list such as the Library's Room, a text area) is not a shortcut.
    const t = e.target;
    if (t instanceof HTMLInputElement || t instanceof HTMLSelectElement || t instanceof HTMLTextAreaElement || (t instanceof HTMLElement && t.isContentEditable) || document.querySelector('dialog[open]')) return;
    const key = e.key;
    // Viewer mode has no tools: Esc leaves it; Page Up / Page Down still step through scenes.
    if (viewerMode.active) {
      if (key === 'Escape') viewerMode.exit();
      else if (key === 'PageDown' || key === 'PageUp') {
        e.preventDefault();
        player.stop();
        controller.stepScene(key === 'PageDown' ? 1 : -1);
      }
      return;
    }
    if (key === 'Control') {
      if (!e.repeat) ctrlSwitched = controller.toggleCopy();
      return;
    }
    if (ctrlSwitched) {
      controller.toggleCopy(true);
      ctrlSwitched = false;
    }
    const lower = key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      const command: Record<string, () => void> = {
        z: () => (e.shiftKey ? controller.redo() : controller.undo()),
        y: () => controller.redo(),
        s: () => void (e.shiftKey ? files.saveAsHere() : files.save()),
        o: () => void files.open(),
        n: () => void files.newDocument(),
        g: () => controller.makeGroup(),
        h: () => (e.altKey ? controller.unhideLast() : e.shiftKey ? controller.unhideAll() : controller.hideSelection()),
        i: () => void files.importModel(),
        // Everything in the model (not the page's text and buttons).
        a: () => controller.selectAll(),
      };
      if (command[lower]) {
        e.preventDefault();
        typing = null;
        command[lower]();
      }
      return;
    }
    if (e.altKey) return;
    // Typing a value goes straight to the Measurements box, as in SketchUp: digits and signs start
    // it; once started, everything printable (units, commas) goes there too.
    // While a tool takes text (editing a label), every printable key is text.
    const startsValue = /^[0-9.,;\-+'"]$/.test(key) || !!controller.tool.acceptsText?.();
    if (!vcb.disabled && key.length === 1 && (typing !== null || startsValue)) {
      typing = (typing ?? '') + key;
      vcb.value = typing;
      e.preventDefault();
      return;
    }
    if (typing !== null && key === 'Backspace') {
      typing = typing.slice(0, -1) || null;
      vcb.value = typing ?? controller.tool.vcbValue();
      e.preventDefault();
      return;
    }
    if (key === 'Enter' && typing !== null) {
      submitTyped();
      e.preventDefault();
      return;
    }
    if (key === 'Enter') {
      controller.enter();
      update();
      return;
    }
    if (key === 'Escape') {
      typing = null;
      if (player.playing) player.stop();
      else if (controller.previewing) controller.endPreview();
      else controller.escape();
      return;
    }
    if (key === 'F1') {
      e.preventDefault();
      showShortcuts();
      return;
    }
    if (key === 'PageDown' || key === 'PageUp') {
      e.preventDefault();
      player.stop();
      controller.stepScene(key === 'PageDown' ? 1 : -1);
      return;
    }
    if (key === 'Delete' || key === 'Backspace') {
      controller.deleteSelection();
      e.preventDefault();
      return;
    }
    const binding = bindingFor(key, e.shiftKey);
    if (!binding) return;
    e.preventDefault();
    const action = binding.action;
    if (action.type === 'tool') setTool(action.tool);
    else if (action.type === 'zoomExtents') viewer.zoomExtents();
    else if (action.type === 'previousView') previousView(viewer, controller);
    else if (action.type === 'backEdges') controller.notify(viewer.toggleBackEdges() ? tr('Back edges shown (K to hide)') : tr('Back edges hidden'));
    else if (action.type === 'search') search.open();
    else if (action.type === 'lock') controller.toggleLock(action.lock);
    else controller.notify(tr('{name} ({label}) is {reason}.', { name: action.name, label: binding.label, reason: action.reason }));
  });

  await guardUnsavedChanges(controller, files);
  void updateTitle();
  update();
  await lifecycle.start();
  const beta = betaNotice();
  if (beta) controller.notify(beta);
  update();
}

/** Warn before closing the window/tab with unsaved changes. */
async function guardUnsavedChanges(controller: ToolController, files: FileCommands): Promise<void> {
  if (!isTauri()) {
    // Not in the dev server: Vite reloads the page on every code change, and the prompt would
    // block those reloads.
    if (import.meta.env.DEV) return;
    window.addEventListener('beforeunload', (e) => {
      if (controller.dirty && !restart.underway) e.preventDefault();
    });
    return;
  }
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  const win = getCurrentWindow();
  await win.onCloseRequested(async (event) => {
    if (!(await files.confirmLeave())) event.preventDefault();
  });
}

/** The icon each button shows, so one that has not changed is not drawn again on every mouse move. */
const shownIcons = new WeakMap<Element, string>();

function setIcon(button: Element, svg: string): void {
  if (shownIcons.get(button) === svg) return;
  shownIcons.set(button, svg);
  button.innerHTML = svg;
}

/** Open the selected group for editing (the same as double-clicking it). */
function editSelectedGroup(controller: ToolController): void {
  const [id] = controller.selection.groups;
  if (id === undefined) controller.notify(tr('Select a group to edit (or double-click it)'));
  else controller.enterGroup(id);
}

/** Back to the view before the last orbit, pan, zoom or standard view. */
/** "3 lines, 1 group, 2 tags", for the Unhide all button. */

/** When a Hide was done, for the list of hides: the time today, else the day and time; with seconds to tell apart hides in the same minute. */
function hideTime(set: HideSet, seconds = false): string {
  if (set.time === null) return tr('Hidden earlier');
  const d = new Date(set.time);
  const today = d.toDateString() === new Date().toDateString();
  const time: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) };
  return today ? d.toLocaleTimeString(locale(), time) : `${d.toLocaleDateString(locale(), { dateStyle: 'medium' })} ${d.toLocaleTimeString(locale(), time)}`;
}

/** The status bar's list of hides (newest first, each brought back on its own) and the other unhide commands. */
function hiddenMenu(controller: ToolController, shown: { shown: boolean; toggle: () => void }): MenuEntry[] {
  const sets = controller.hideSets();
  const isolated = controller.isolatedSet;
  const minutes = sets.map((s) => hideTime(s));
  const entries: MenuEntry[] = sets.slice(0, 12).map((s, i) => ({
    label: tr('Unhide {hideTime}: {hiddenSummary}{extra}', { hideTime: hideTime(s, minutes.filter((m) => m === minutes[i]).length > 1), hiddenSummary: hiddenSummary(s), extra: s.id === isolated ? tr(' (Hide Others)') : '' }),
    run: () => controller.unhideSet(s.id),
  }));
  if (sets.length > 12) entries.push({ label: tr('{sets} older hides (Unhide all brings them back)', { sets: sets.length - 12 }), run: () => undefined, disabled: true });
  if (entries.length) entries.push('separator');
  entries.push({ label: tr('Unhide Last'), run: () => controller.unhideLast(), disabled: !sets.length, shortcut: 'Ctrl+Alt+H' });
  if (isolated !== null) entries.push({ label: tr('Show Others'), run: () => controller.showOthers() });
  entries.push({ label: shown.shown ? tr('✓ Show Hidden') : tr('Show Hidden'), run: () => shown.toggle() });
  entries.push({ label: controller.editingName === null ? tr('Unhide All') : tr('Unhide All in Group'), run: () => controller.unhideAll(), shortcut: 'Ctrl+Shift+H' });
  return entries;
}

function previousView(viewer: Viewer, controller: ToolController): void {
  if (!viewer.previousView()) controller.notify(tr('No previous view'));
}

/** Everything the Search box can run: all tools, then file, edit, view and guide actions. */
/** View actions the toolbar and Search share. */
interface ViewActions {
  /** Go to a standard view (Iso, Top, Front…). */
  goToView(v: StandardViewId): void;
  /** The Views button: on to the next standard view, round in order. */
  nextView(): void;
  /** The standard view the Views button shows (the one it last went to). */
  currentView(): (typeof STANDARD_VIEWS)[number];
  setFaces(faces: FaceStyle): void;
  toggleProjection(): void;
  /** Sky and ground (or a plain background colour): a window with presets, kept on this device. */
  chooseBackground(): Promise<void>;
  toggleShadows(): void;
  /** Sun and shadows: time, day, place and north. */
  chooseSun(): Promise<void>;
  toggleScenes(): void;
  /** The Tags panel: show and hide groups by tag (layers). */
  toggleTags(): void;
  toggleComponents(): void;
  /** All the standard views (right-click on the Views button) and the face styles, as menus under their toolbar buttons. */
  viewsMenu(anchor: HTMLElement): void;
  styleMenu(anchor: HTMLElement): void;
  /** The Library panel: ready-made objects to place. */
  toggleLibrary(): void;
  toggleTools(): void;
  /** Hide the top bar (it shrinks to a thin strip with a tab), or show it again. */
  toggleTopBar(): void;
  /** Put the tool palette on the other side of the view. */
  togglePaletteSide(): void;
  /** Put the tools back in their usual order (they can be dragged to new places). */
  resetToolOrder(): void;
  /** Choose which tools are in the palette. */
  customiseTools(): void;
  /** Viewer mode: tools put away, touch navigation (see ViewerMode). */
  enterViewer(): void;
  player: ScenePlayer;
}

interface ViewButtons {
  /** Shows the current standard view; a click goes to the next one. */
  views: HTMLButtonElement;
  /** Shows the current face style; opens the style menu. */
  style: HTMLButtonElement;
  projection: HTMLButtonElement;
  scenes: HTMLButtonElement;
  tags: HTMLButtonElement;
  components: HTMLButtonElement;
  history: HTMLButtonElement;
  library: HTMLButtonElement;
}

type StandardViewId = Exclude<StandardView, 'bottom'>;

const STANDARD_VIEWS: [StandardViewId, string, string][] = [
  ['iso', tr('Iso'), ICONS.iso],
  ['top', tr('Top'), ICONS.top],
  ['front', tr('Front'), ICONS.front],
  ['right', tr('Right'), ICONS.right],
  ['back', tr('Back'), ICONS.back],
  ['left', tr('Left'), ICONS.left],
];

/** A small down arrow on toolbar buttons that open a menu. */
const MENU_CARET = `<svg class="menu-caret" viewBox="0 0 8 8" aria-hidden="true"><path d="M1 2.5 4 5.5 7 2.5" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>`;

const FACE_STYLES: [FaceStyle, string, string][] = [
  ['textured', tr('Textured'), ICONS.styleTextured],
  ['shaded', tr('Shaded (colours, no textures)'), ICONS.styleShaded],
  ['wireframe', tr('Wireframe (edges only)'), ICONS.styleWireframe],
  ['xray', tr('X-ray (see-through faces)'), ICONS.styleXray],
];

/** Keeping work safe and the app current (toolbar and Search share these). */
interface KeepActions {
  /** Design Properties: the design's units and precision. */
  designProperties(): void;
  /** Describe something and copy the instructions for an AI (Library). */
  designWithAi(): void;
  /** Paste or open a design an AI wrote, and place it (Library). */
  importAiDesign(): void;
  toggleHistory(): void;
  settings(): void;
  /** The languages, in a menu under the button. */
  language(anchor: HTMLElement): void;
  checkUpdates(): void;
  about(): void;
  saveCopy(): void;
  /** Save a copy in the plain format VormCraft 0.9 opens (offered once files are zipped). */
  saveCopyForOlder(): void;
  /** The Help menu, under its toolbar button. */
  help(anchor: HTMLElement): void;
  /** Show the saved design in its folder (or its Google Drive folder). */
  showSaved(): void;
  /** The Save menu, under the arrow beside the Save button. */
  saveMenu(anchor: HTMLElement): void;
  /** The Export menu (STL or OBJ), under its toolbar button. */
  exportMenu(anchor: HTMLElement): void;
  /** Google Drive (null while it is switched off). */
  readonly drive: DriveCommands | null;
  /** The Google Drive menu, under its toolbar button. */
  driveMenu(anchor: HTMLElement): void;
}

function commandList(viewer: Viewer, controller: ToolController, files: FileCommands, setTool: (id: ToolId) => void, toggleMaterials: () => void, view: ViewActions, showEntityInfo: () => void, keep: KeepActions, mergeShapes: () => void): Command[] {
  const keyOf = (pred: (b: (typeof KEY_BINDINGS)[number]) => boolean) => KEY_BINDINGS.find(pred)?.label;
  const tools: Command[] = TOOLS.map((t) => ({
    id: `tool:${t.id}`,
    name: t.label,
    keywords: ['tool', ...(t.keywords ?? [])],
    shortcut: keyOf((b) => b.action.type === 'tool' && b.action.tool === t.id),
    run: () => setTool(t.id),
  }));
  const views = (['iso', 'top', 'front', 'right', 'back', 'left'] as const).map((v) => ({
    id: `view:${v}`,
    name: { iso: tr('Iso View'), top: tr('Top View'), front: tr('Front View'), right: tr('Right View'), back: tr('Back View'), left: tr('Left View') }[v],
    keywords: ['camera', 'standard view'],
    run: () => view.goToView(v),
  }));
  return [
    ...tools,
    { id: 'file:new', name: tr('New'), keywords: ['file', 'document'], shortcut: 'Ctrl+N', run: () => void files.newDocument() },
    { id: 'file:open', name: tr('Open…'), keywords: ['file', 'load'], shortcut: 'Ctrl+O', run: () => void files.open() },
    { id: 'file:save', name: tr('Save'), keywords: ['file'], shortcut: 'Ctrl+S', run: () => void files.save() },
    { id: 'file:saveas', name: tr('Save As…'), keywords: ['file', 'new file', 'location'], shortcut: 'Ctrl+Shift+S', run: () => void files.saveAsHere() },
    ...(files.native ? [{ id: 'file:saveas-computer', name: tr('Save As on This Computer…'), keywords: ['file', 'location', 'folder'], run: () => void files.save(true) }] : []),
    { id: 'file:where', name: tr('Show Where the Design Is Saved'), keywords: ['file', 'folder', 'location', 'path', 'explorer', 'find', 'reveal'], run: keep.showSaved },
    ...(keep.drive
      ? [
          { id: 'drive:save', name: tr('Save to Google Drive…'), keywords: ['file', 'cloud', 'drive', 'google', 'upload'], run: () => void keep.drive!.saveAs() },
          { id: 'drive:open', name: tr('Open from Google Drive…'), keywords: ['file', 'cloud', 'drive', 'google', 'load'], run: () => void keep.drive!.open() },
          { id: 'drive:autosave', name: tr('Autosave a Copy to Google Drive (on/off)'), keywords: ['cloud', 'drive', 'google', 'backup'], run: () => void keep.drive!.toggleAutosave() },
          { id: 'drive:settings-save', name: tr('Save This Device’s Settings to Google Drive…'), keywords: ['settings', 'preferences', 'sync', 'cloud', 'drive', 'google', 'device'], run: () => void keep.drive!.saveSettings() },
          { id: 'drive:settings-load', name: tr('Load Settings from Google Drive…'), keywords: ['settings', 'preferences', 'sync', 'cloud', 'drive', 'google', 'device', 'restore'], run: () => void keep.drive!.loadSettings() },
        ]
      : []),
    { id: 'file:copy', name: tr('Save a Copy Without History…'), keywords: ['file', 'share', 'send', 'export'], run: keep.saveCopy },
    // Only while some people may still have 0.9 (from 1.0, when files are zipped, until about 1.2).
    ...(WRITE_ZIPPED ? [{ id: 'file:older', name: tr('Save a Copy for Older VormCraft (0.9)…'), keywords: ['file', 'share', 'send', 'old', 'version', 'compatible'], run: keep.saveCopyForOlder }] : []),
    { id: 'file:history', name: tr('History (earlier versions)'), keywords: ['versions', 'restore', 'backup', 'go back', 'revert'], run: keep.toggleHistory },
    { id: 'file:properties', name: tr('Design Properties (Units)…'), keywords: ['units', 'millimetres', 'centimetres', 'metres', 'inches', 'feet', 'precision', 'model info'], run: keep.designProperties },
    { id: 'app:language', name: tr('Language'), keywords: ['language', 'translation', 'locale', ...LANGUAGES.flatMap((l) => [l.name, l.english])], run: () => keep.language(document.querySelector<HTMLElement>('.language-button')!) },
    { id: 'app:settings', name: tr('Settings'), keywords: ['preferences', 'options', 'autosave', 'backup folder'], run: keep.settings },
    { id: 'app:update', name: tr('Check for Updates'), keywords: ['version', 'upgrade', 'new version'], run: keep.checkUpdates },
    { id: 'help:keys', name: tr('Keyboard and Mouse'), keywords: ['shortcuts', 'keys', 'help'], shortcut: 'F1', run: showShortcuts },
    { id: 'help:new', name: tr('What’s New in This Version'), keywords: ['release notes', 'changelog', 'help'], run: () => void openLink(LINKS.releaseNotes) },
    { id: 'help:support', name: tr('Support VormCraft ♥'), keywords: ['donate', 'donation', 'sponsor', 'tip', 'coffee', 'qris', 'help'], run: showSupport },
    { id: 'help:issue', name: tr('Report a Problem or Idea'), keywords: ['bug', 'feedback', 'issue', 'help'], run: () => void openLink(LINKS.newIssue) },
    { id: 'app:about', name: tr('About VormCraft'), keywords: ['version', 'graphics', 'gpu', 'help'], run: keep.about },
    { id: 'file:import', name: tr('Import SketchUp, OBJ, STL or DXF…'), keywords: ['file', 'open', 'skp', 'sketchup', 'mesh', '3d print', 'load', 'dxf', 'cad', 'autocad', 'drawing'], shortcut: 'Ctrl+I', run: () => void files.importModel() },
    { id: 'file:stl', name: tr('Export STL…'), keywords: ['export', '3d print', 'mesh'], run: () => void files.exportStl() },
    { id: 'file:obj', name: tr('Export OBJ…'), keywords: ['export', 'mesh'], run: () => void files.exportObj() },
    { id: 'edit:undo', name: tr('Undo'), keywords: ['edit'], shortcut: 'Ctrl+Z', run: () => controller.undo() },
    { id: 'edit:redo', name: tr('Redo'), keywords: ['edit'], shortcut: 'Ctrl+Y', run: () => controller.redo() },
    { id: 'edit:selectall', name: tr('Select All'), keywords: ['edit', 'selection'], shortcut: 'Ctrl+A', run: () => controller.selectAll() },
    { id: 'edit:delete', name: tr('Delete Selection'), keywords: ['edit', 'erase', 'remove'], shortcut: 'Delete', run: () => controller.deleteSelection() },
    { id: 'shapes:merge', name: tr('Merge Shapes…'), keywords: ['shapes', 'union', 'unify', 'join', 'combine', 'boolean', 'solid'], run: mergeShapes },
    { id: 'shapes:intersect', name: tr('Intersect Shapes'), keywords: ['shapes', 'common', 'overlap', 'shared', 'boolean', 'solid'], run: () => controller.intersectSelection() },
    { id: 'shapes:separate', name: tr('Make Separate Solid'), keywords: ['shapes', 'separate', 'split', 'bump', 'detach', 'part', 'cut off', 'solid', 'group'], run: () => controller.separateSelection() },
    { id: 'group:make', name: tr('Make Group'), keywords: ['group', 'combine'], shortcut: 'Ctrl+G', run: () => controller.makeGroup() },
    { id: 'component:make', name: tr('Make Component'), keywords: ['component', 'linked', 'copies', 'instance', 'block'], run: () => controller.makeComponent() },
    { id: 'component:copies', name: tr('Select All Copies'), keywords: ['component', 'instances', 'same', 'linked'], run: () => (controller.selectedComponents().size ? controller.selectCopies([...controller.selectedComponents()]) : controller.notify(tr('Select a component first'))) },
    { id: 'components:panel', name: tr('Components'), keywords: ['component', 'copies', 'list', 'in this design', 'replace', 'instances', 'blocks'], run: view.toggleComponents },
    { id: 'component:unique', name: tr('Make Unique'), keywords: ['component', 'unlink', 'unique', 'copy'], run: () => controller.makeUnique() },
    { id: 'section:cut', name: tr('Section Cut On/Off'), keywords: ['section', 'cut', 'plane', 'inside'], run: () => controller.toggleSectionCut() },
    { id: 'section:reverse', name: tr('Reverse Section Cut'), keywords: ['section', 'cut', 'flip'], run: () => controller.reverseSection() },
    { id: 'section:next', name: tr('Next Section Plane'), keywords: ['section', 'cut', 'plane'], run: () => controller.nextSection() },
    { id: 'section:planes', name: tr('Show/Hide Section Planes'), keywords: ['section', 'planes', 'hide', 'show'], run: () => controller.toggleSectionPlanes() },
    { id: 'section:delete', name: tr('Delete Section Plane'), keywords: ['section', 'plane', 'remove'], run: () => controller.deleteSection() },
    { id: 'group:explode', name: tr('Explode Group'), keywords: ['group', 'ungroup', 'explode'], run: () => controller.explodeSelection() },
    { id: 'group:edit', name: tr('Edit Group'), keywords: ['group', 'open', 'enter'], run: () => editSelectedGroup(controller) },
    { id: 'group:close', name: tr('Close Group'), keywords: ['group', 'exit', 'leave'], run: () => controller.exitGroup() },
    { id: 'view:extents', name: tr('Zoom Extents'), keywords: ['camera', 'fit'], shortcut: 'Shift+Z', run: () => viewer.zoomExtents() },
    { id: 'view:previous', name: tr('Previous View'), keywords: ['camera', 'back', 'undo view'], shortcut: 'Shift+V', run: () => previousView(viewer, controller) },
    ...views,
    { id: 'view:backedges', name: tr('Back Edges'), keywords: ['hidden', 'x-ray', 'view'], shortcut: 'K', run: () => controller.notify(viewer.toggleBackEdges() ? tr('Back edges shown (K to hide)') : tr('Back edges hidden')) },
    { id: 'view:materials', name: tr('Materials'), keywords: ['paint', 'colour', 'color', 'texture'], run: toggleMaterials },
    ...FACE_STYLES.map(([f, label]) => ({ id: `style:${f}`, name: tr('Style: {label}', { label }), keywords: ['style', 'display', 'faces', 'view'], run: () => view.setFaces(f) })),
    { id: 'view:projection', name: tr('Parallel / Perspective Projection'), keywords: ['camera', 'orthographic', 'ortho', 'perspective', 'parallel'], run: view.toggleProjection },
    { id: 'view:background', name: tr('Sky and Ground…'), keywords: ['style', 'background', 'colour', 'color', 'sky', 'ground', 'grass', 'clouds', 'horizon'], run: () => void view.chooseBackground() },
    { id: 'view:shadows', name: tr('Show or Hide Shadows'), keywords: ['sun', 'light', 'shade'], run: () => view.toggleShadows() },
    { id: 'view:sun', name: tr('Sun and shadows…'), keywords: ['light', 'time', 'date', 'place', 'north', 'sunrise', 'sunset', 'latitude'], run: () => void view.chooseSun() },
    { id: 'view:viewer', name: tr('Viewer Mode'), keywords: ['touch', 'phone', 'tablet', 'mobile', 'look', 'present', 'eye'], run: view.enterViewer },
    { id: 'view:topbar', name: tr('Show / Hide Top Bar'), keywords: ['toolbar', 'menu', 'header', 'hide', 'room', 'full screen', 'top'], run: view.toggleTopBar },
    { id: 'view:tools-side', name: tr('Move Tools to the Other Side'), keywords: ['palette', 'left', 'right', 'dock', 'layout', 'position'], run: view.togglePaletteSide },
    { id: 'view:tools-customise', name: tr('Customise Tools…'), keywords: ['palette', 'toolset', 'remove', 'add', 'essentials', 'minimal', 'layout'], run: view.customiseTools },
    { id: 'view:tools-reset', name: tr('Reset Tool Order'), keywords: ['palette', 'order', 'layout', 'arrange', 'default'], run: view.resetToolOrder },
    { id: 'view:tools', name: tr('Show / Hide Tools'), keywords: ['palette', 'toolbar', 'icons', 'collapse', 'tab', 'hide', 'room'], run: view.toggleTools },
    { id: 'ai:design', name: tr('Design with AI…'), keywords: ['ai', 'chatgpt', 'claude', 'gemini', 'copilot', 'generate', 'describe', 'prompt', 'template', 'make', 'create', 'library'], run: keep.designWithAi },
    { id: 'ai:import', name: tr('Import AI Design…'), keywords: ['ai', 'paste', 'json', 'design file', 'build file', 'generate', 'library', 'place'], run: keep.importAiDesign },
    { id: 'library:panel', name: tr('Library'), keywords: ['objects', 'furniture', 'components', 'models', 'catalogue', 'catalog', 'place', 'insert', 'kitchen', 'bathroom', 'sofa', 'bed', 'table', 'chair'], run: view.toggleLibrary },
    { id: 'scenes:panel', name: tr('Scenes'), keywords: ['scene', 'view', 'pages', 'tabs'], run: view.toggleScenes },
    { id: 'tags:panel', name: tr('Tags'), keywords: ['tag', 'layer', 'layers', 'show', 'hide', 'visibility'], run: view.toggleTags },
    { id: 'scenes:add', name: tr('Add Scene'), keywords: ['scene', 'save view'], run: () => controller.addScene() },
    { id: 'scenes:update', name: tr('Update Scene'), keywords: ['scene', 'overwrite'], run: () => (controller.currentScene !== null ? controller.updateScene(controller.currentScene) : controller.notify(tr('Go to a scene first, then update it'))) },
    { id: 'scenes:next', name: tr('Next Scene'), keywords: ['scene'], shortcut: 'Page Down', run: () => controller.stepScene(1) },
    { id: 'scenes:previous', name: tr('Previous Scene'), keywords: ['scene'], shortcut: 'Page Up', run: () => controller.stepScene(-1) },
    { id: 'scenes:play', name: tr('Play Scenes (Slideshow)'), keywords: ['scene', 'animation', 'walkthrough', 'slideshow'], run: () => view.player.toggle() },
    { id: 'edit:info', name: tr('Entity Info'), keywords: ['properties', 'details', 'area', 'length', 'rename'], run: showEntityInfo },
    { id: 'edit:reverse', name: tr('Reverse Faces'), keywords: ['flip', 'orient', 'inside out', 'normal'], run: () => controller.reverseSelectedFaces() },
    { id: 'edit:soften', name: tr('Soften Edges'), keywords: ['smooth', 'hide edges'], run: () => controller.softenSelection(true) },
    { id: 'edit:unsoften', name: tr('Unsoften Edges'), keywords: ['smooth', 'show edges', 'hard'], run: () => controller.softenSelection(false) },
    ...([tr('Red'), tr('Green'), tr('Blue')] as const).map((c, i) => ({ id: `edit:flip${c}`, name: tr('Flip Along {c} Direction', { c }), keywords: ['mirror', 'flip'], run: () => controller.flipSelection(i as 0 | 1 | 2) })),
    { id: 'view:zoomselection', name: tr('Zoom Selection'), keywords: ['camera', 'fit', 'focus'], run: () => controller.zoomSelection() },
    { id: 'select:edges', name: tr('Select Bounding Edges'), keywords: ['selection'], run: () => controller.selectBoundingEdges() },
    { id: 'select:connected', name: tr('Select Connected Faces'), keywords: ['selection'], run: () => controller.selectConnectedFaces() },
    { id: 'select:allconnected', name: tr('Select All Connected'), keywords: ['selection'], run: () => controller.selectAllConnected() },
    { id: 'select:material', name: tr('Select All with Same Material'), keywords: ['selection', 'paint'], run: () => controller.selectSameMaterial() },
    { id: 'group:hide', name: tr('Hide Selection'), keywords: ['hide', 'visibility', 'group', 'lines', 'edges'], shortcut: 'Ctrl+H', run: () => controller.hideSelection() },
    { id: 'edit:unhide', name: tr('Unhide Selected'), keywords: ['show', 'unhide', 'lines', 'edges', 'faces', 'labels'], run: () => controller.unhideSelection() },
    { id: 'edit:unhideLast', name: tr('Unhide Last'), keywords: ['show', 'unhide', 'undo hide', 'last'], shortcut: 'Ctrl+Alt+H', run: () => controller.unhideLast() },
    { id: 'edit:hideOthers', name: tr('Hide Others'), keywords: ['isolate', 'hide', 'rest', 'only', 'focus'], run: () => controller.hideOthers() },
    { id: 'edit:showOthers', name: tr('Show Others'), keywords: ['isolate', 'unhide', 'rest', 'show'], run: () => controller.showOthers() },
    {
      id: 'view:hiddenLines',
      name: tr('Show Hidden (on/off)'),
      keywords: ['hidden', 'lines', 'edges', 'faces', 'labels', 'dashed', 'faded', 'unhide'],
      run: () => {
        controller.showHidden = !controller.showHidden;
        controller.notify(controller.showHidden ? tr('Hidden things shown faded: select some, then Ctrl+H or right-click → Unhide') : tr('Hidden things not shown'));
      },
    },
    { id: 'group:unhide', name: tr('Unhide All'), keywords: ['show', 'unhide', 'visibility', 'group', 'lines', 'edges'], shortcut: 'Ctrl+Shift+H', run: () => controller.unhideAll() },
    { id: 'guides:toggle', name: tr('Show/Hide Guides'), keywords: ['guide', 'construction'], run: () => controller.toggleGuides() },
    { id: 'guides:delete', name: tr('Delete All Guides'), keywords: ['guide', 'construction'], run: () => controller.deleteGuides() },
  ];
}

const cursors = new Map<string, string>();
let shownCursor: string | null = null;

/** The viewport's mouse cursor shows the active tool's icon (`toolCursor`), with a + in copy mode; orbiting and panning still override it. */
function setToolCursor(id: ToolId, copy: boolean): void {
  const canvas = document.querySelector<HTMLElement>('.viewport-canvas');
  const key = `${id}${copy ? '+' : ''}`;
  if (shownCursor === key || !canvas) return;
  shownCursor = key;
  if (!cursors.has(key)) cursors.set(key, toolCursor(id, TOOLS.find((t) => t.id === id)?.icon ?? '', copy));
  canvas.style.setProperty('--tool-cursor', cursors.get(key)!);
}

const PALETTE_KEY = 'vormcraft.palette.hidden';
const PALETTE_ORDER_KEY = 'vormcraft.palette.order';
const PALETTE_SIDE_KEY = 'vormcraft.palette.side';
const PALETTE_TOOLS_KEY = 'vormcraft.palette.tools';
/** Tools that are always in the palette. */
const KEEP_TOOLS: readonly ToolId[] = ['select'];
/** The Essentials preset: the tools most models are made with. */
const ESSENTIAL_TOOLS: readonly ToolId[] = ['select', 'eraser', 'line', 'rectangle', 'circle', 'arc2', 'pushpull', 'offset', 'move', 'rotate', 'scale', 'tape', 'dimension', 'paint', 'orbit', 'pan', 'zoom'];
const TOOLBAR_KEY = 'vormcraft.toolbar.hidden';

/** Layout choices are kept on this device; without storage they last for the session. */
function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Not remembered.
  }
}

interface PaletteControls {
  /** Tuck the tools away into a narrow tab, or bring them back. */
  toggle(): void;
  side(): 'left' | 'right';
  setSide(side: 'left' | 'right'): void;
  /** Whether the tools are in a different order from the usual one. */
  reordered(): boolean;
  resetOrder(): void;
  /** Choose which tools are in the palette (a list with presets). */
  customise(): void;
  /** Tools from a newer version left out of a chosen palette when it opened (offered as new). */
  readonly fresh: ToolId[];
}

/**
 * The tool palette, with a bar at the top that tucks it away into a narrow tab (for more room to
 * model); clicking the tab brings the tools back. Tools can be dragged to new places, left out
 * (they stay under the ⋯ More tools button at the end), the palette can sit on the left or the
 * right of the view, and right-clicking it offers those (and `more`). All of it is remembered on
 * the device.
 */
function buildPalette(buttons: Map<ToolId, HTMLButtonElement>, setTool: (id: ToolId) => void, menu: ContextMenu, more: () => MenuEntry[]): PaletteControls {
  const app = document.querySelector<HTMLElement>('.app')!;
  const palette = document.getElementById('palette')!;
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'palette-toggle';
  const show = (hidden: boolean) => {
    palette.classList.toggle('collapsed', hidden);
    const title = hidden ? tr('Show the tools') : tr('Hide the tools');
    toggle.title = title;
    toggle.setAttribute('aria-label', title);
    toggle.setAttribute('aria-expanded', String(!hidden));
    toggle.innerHTML = hidden ? ICONS.expandRight : ICONS.collapseLeft;
    store(PALETTE_KEY, hidden ? '1' : '0');
  };
  const flip = () => show(!palette.classList.contains('collapsed'));
  toggle.addEventListener('click', () => {
    flip();
    toggle.blur(); // keep keyboard input going to the viewport / Measurements box
  });
  palette.append(toggle);

  const ids = TOOLS.map((t) => t.id);
  let saved: unknown = null;
  try {
    saved = JSON.parse(stored(PALETTE_ORDER_KEY) ?? 'null');
  } catch {
    // A damaged order: the usual one.
  }
  let order = orderTools(saved, ids);
  let savedChoice: unknown = null;
  try {
    savedChoice = JSON.parse(stored(PALETTE_TOOLS_KEY) ?? 'null');
  } catch {
    // A damaged choice: every tool.
  }
  let { choice, fresh } = readPaletteChoice(savedChoice, ids, KEEP_TOOLS);
  const label = (id: ToolId) => TOOLS.find((t) => t.id === id)!.label;
  // The tools left out of the palette, one click away (with a dot while some are new).
  const moreButton = iconButton(ICONS.more, '', () => {
    const r = moreButton.getBoundingClientRect();
    const hidden = order.filter((id) => choice.hidden.includes(id));
    const unseen = choice.unseen;
    if (unseen.length) setChoice({ ...choice, unseen: [] });
    menu.open(
      [
        ...hidden.map((id) => ({ label: unseen.includes(id) ? tr('{id} (new)', { id: label(id) }) : label(id), run: () => setTool(id) })),
        'separator',
        { label: tr('Add to Palette'), items: hidden.map((id) => ({ label: label(id), run: () => setChoice(showTool(choice, id, true, KEEP_TOOLS)) })) },
        { label: tr('Customise Tools…'), run: () => void customise() },
      ],
      r.right + 2,
      r.top,
    );
  });
  moreButton.classList.add('palette-more');
  const toolOf = new Map<HTMLElement, ToolId>();
  for (const t of TOOLS) {
    const b = iconButton(t.icon, tr('{withShortcut} · drag to move', { withShortcut: withShortcut(t.label, t.id) }), () => setTool(t.id));
    buttons.set(t.id, b);
    toolOf.set(b, t.id);
  }
  const layout = () => {
    for (const id of choice.hidden) buttons.get(id)!.remove();
    palette.append(...order.filter((id) => !choice.hidden.includes(id)).map((id) => buttons.get(id)!));
    if (choice.hidden.length) palette.append(moreButton);
    else moreButton.remove();
    moreButton.classList.toggle('has-new', choice.unseen.length > 0);
    moreButton.title = tr('More tools: {hidden}{extra}', { hidden: choice.hidden.map(label).join(', '), extra: choice.unseen.length ? ` (new: ${choice.unseen.map(label).join(', ')})` : '' });
  };
  const setChoice = (next: PaletteChoice<ToolId>) => {
    choice = next;
    store(PALETTE_TOOLS_KEY, choice.hidden.length || choice.unseen.length ? JSON.stringify(choice) : null);
    layout();
  };
  const customise = async () => {
    const shown = await showCustomiseToolsDialog(
      TOOLS,
      new Set(ids.filter((id) => !choice.hidden.includes(id))),
      KEEP_TOOLS,
      [
        { label: tr('Essentials'), tools: ESSENTIAL_TOOLS },
        { label: tr('All tools'), tools: ids },
      ],
    );
    if (shown) setChoice(choosePaletteTools(ids, shown, KEEP_TOOLS));
  };
  // Remember what the palette now knows about, so new tools are only new once.
  if (fresh.length) setChoice(choice);
  const setOrder = (next: ToolId[]) => {
    order = next;
    store(PALETTE_ORDER_KEY, order.join() === ids.join() ? null : JSON.stringify(order));
    layout();
  };
  layout();

  // Dragging a tool (further than a click wobble) moves it before or after the tool it is dropped on.
  let drag: { id: ToolId; x: number; y: number; active: boolean; target: { id: ToolId; after: boolean } | null } | null = null;
  let swallowClick = false;
  const clearMarks = () => {
    for (const b of buttons.values()) b.classList.remove('dragging', 'drop-before', 'drop-after');
    palette.classList.remove('reordering');
  };
  palette.addEventListener('pointerdown', (e) => {
    const b = e.button === 0 && e.target instanceof Element ? e.target.closest<HTMLElement>('.icon-button') : null;
    const id = b ? toolOf.get(b) : undefined;
    drag = id ? { id, x: e.clientX, y: e.clientY, active: false, target: null } : null;
  });
  window.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (!drag.active) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
      drag.active = true;
      buttons.get(drag.id)!.classList.add('dragging');
      palette.classList.add('reordering');
    }
    for (const b of buttons.values()) b.classList.remove('drop-before', 'drop-after');
    const over = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('.icon-button');
    const id = over ? toolOf.get(over) : undefined;
    if (!over || !id || id === drag.id) {
      drag.target = null;
      return;
    }
    const r = over.getBoundingClientRect();
    const after = e.clientX > r.left + r.width / 2;
    over.classList.add(after ? 'drop-after' : 'drop-before');
    drag.target = { id, after };
  });
  const finish = (apply: boolean) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (!d.active) return;
    clearMarks();
    if (apply && d.target) setOrder(moveTool(order, d.id, d.target.id, d.target.after));
    // The release after a drag is not a click on the tool.
    swallowClick = true;
    setTimeout(() => (swallowClick = false), 0);
  };
  window.addEventListener('pointerup', () => finish(true));
  window.addEventListener('pointercancel', () => finish(false));
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && drag?.active) {
        e.stopPropagation();
        finish(false);
      }
    },
    true,
  );
  palette.addEventListener(
    'click',
    (e) => {
      if (!swallowClick) return;
      e.stopPropagation();
      e.preventDefault();
    },
    true,
  );

  const setSide = (side: 'left' | 'right') => {
    app.classList.toggle('palette-right', side === 'right');
    store(PALETTE_SIDE_KEY, side === 'right' ? 'right' : null);
  };
  const controls: PaletteControls = {
    toggle: flip,
    side: () => (app.classList.contains('palette-right') ? 'right' : 'left'),
    setSide,
    reordered: () => order.join() !== ids.join(),
    resetOrder: () => setOrder(ids),
    customise: () => void customise(),
    fresh,
  };
  palette.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const b = e.target instanceof Element ? e.target.closest<HTMLElement>('.icon-button') : null;
    const tool = b ? toolOf.get(b) : undefined;
    menu.open(
      [
        ...(tool ? [{ label: tr('Remove {tool} from Palette', { tool: label(tool) }), run: () => setChoice(showTool(choice, tool, false, KEEP_TOOLS)), disabled: KEEP_TOOLS.includes(tool) }] : []),
        { label: tr('Customise Tools…'), run: () => void customise() },
        { label: tr('Show All Tools'), run: () => setChoice(choosePaletteTools(ids, ids, KEEP_TOOLS)), disabled: choice.hidden.length === 0 },
        'separator',
        controls.side() === 'left' ? { label: tr('Move Tools to the Right'), run: () => setSide('right') } : { label: tr('Move Tools to the Left'), run: () => setSide('left') },
        { label: tr('Reset Tool Order'), run: controls.resetOrder, disabled: !controls.reordered() },
        { label: palette.classList.contains('collapsed') ? tr('Show Tools') : tr('Hide Tools'), run: flip },
        ...more(),
      ],
      e.clientX,
      e.clientY,
    );
  });

  show(stored(PALETTE_KEY) === '1');
  setSide(stored(PALETTE_SIDE_KEY) === 'right' ? 'right' : 'left');
  return controls;
}

/**
 * Hiding the top bar: the toolbar shrinks to a thin strip with a tab to bring it back
 * (remembered on the device).
 */
function topBarToggle(): { toggle(): void; hidden(): boolean } {
  const app = document.querySelector<HTMLElement>('.app')!;
  const set = (hidden: boolean) => {
    app.classList.toggle('toolbar-hidden', hidden);
    store(TOOLBAR_KEY, hidden ? '1' : null);
    refitToolbar();
  };
  set(stored(TOOLBAR_KEY) === '1');
  return { toggle: () => set(!app.classList.contains('toolbar-hidden')), hidden: () => app.classList.contains('toolbar-hidden') };
}

function buildToolbar(viewer: Viewer, controller: ToolController, files: FileCommands, toggleMaterials: () => void, view: ViewActions, keep: KeepActions, shapesMenu: (anchor: HTMLElement) => void) {
  const bar = document.getElementById('toolbar')!;
  const brand = document.createElement('span');
  brand.className = 'brand';
  const logo = document.createElement('img');
  logo.src = './icons/icon-192.png';
  logo.alt = '';
  logo.title = 'VormCraft';
  const docName = Object.assign(document.createElement('span'), { className: 'doc-name' });
  // The design's name opens Design Properties (its units).
  docName.addEventListener('click', keep.designProperties);
  brand.append(logo, docName);
  bar.append(brand);
  // Viewer mode: easy to spot and tap on a phone or tablet.
  const viewerButton = iconButton(ICONS.eye, tr('Viewer mode: look around the model with touch (one finger pans, two fingers zoom and orbit); the tools are put away'), view.enterViewer);
  viewerButton.classList.add('viewer-enter');
  bar.append(viewerButton);
  const sep = () => bar.append(Object.assign(document.createElement('span'), { className: 'sep' }));

  bar.append(
    iconButton(ICONS.newDoc, tr('New (Ctrl+N)'), () => void files.newDocument()),
    iconButton(ICONS.open, tr('Open (Ctrl+O)'), () => void files.open()),
    iconButton(ICONS.save, tr('Save (Ctrl+S) · Save As (Ctrl+Shift+S) · right-click or the arrow beside it for more'), () => void files.save()),
  );
  // Beside Save: where the design is saved, and saving it somewhere else.
  const saveButton = bar.lastElementChild as HTMLButtonElement;
  const saveMore = iconButton(ICONS.caret, tr('Where it is saved · Save As, Save to Google Drive…'), () => keep.saveMenu(saveMore));
  saveMore.classList.add('caret-button');
  saveButton.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    keep.saveMenu(saveButton);
  });
  bar.append(saveMore);
  // Always made, hidden while Google Drive is switched off (it can be switched on in Settings).
  const driveButton = iconButton(ICONS.cloud, tr('Google Drive: save, open, autosave a copy'), () => keep.driveMenu(driveButton));
  if (!keep.drive) driveButton.style.display = 'none';
  bar.append(driveButton);
  bar.append(
    textButton(ICONS.importFile, tr('Import'), tr('Import a SketchUp (.skp), OBJ, STL or DXF file (Ctrl+I)'), () => void files.importModel()),
  );
  const libraryButton = textButton(ICONS.library, tr('Library'), tr('Library: furniture, kitchen, bathroom and more, at real sizes, to place in the model'), view.toggleLibrary);
  bar.append(libraryButton);
  sep();
  const undoButton = iconButton(ICONS.undo, tr('Undo (Ctrl+Z)'), () => controller.undo());
  const redoButton = iconButton(ICONS.redo, tr('Redo (Ctrl+Y)'), () => controller.redo());
  bar.append(undoButton, redoButton);
  sep();
  // Shapes: merge, subtract and intersect solids, from a menu under the button.
  const shapesButton = textButton(ICONS.shapes, tr('Shapes'), tr('Shapes: merge, subtract or intersect solids'), () => shapesMenu(shapesButton));
  shapesButton.insertAdjacentHTML('beforeend', MENU_CARET);
  bar.append(shapesButton);
  sep();
  const exportButton = textButton(ICONS.exportFile, tr('Export'), tr('Export: STL (for 3D printing) or OBJ'), () => keep.exportMenu(exportButton));
  bar.append(exportButton);
  sep();
  bar.append(iconButton(ICONS.zoomExtents, withShortcut(tr('Zoom Extents')), () => viewer.zoomExtents()));
  bar.append(iconButton(ICONS.previousView, withShortcut(tr('Previous View')), () => previousView(viewer, controller)));
  // One button for the standard views (a click goes on to the next; right-click lists them all)
  // and one for the face styles, opening a short menu, so the toolbar fits on one row.
  const viewsButton = iconButton(ICONS.iso, '', view.nextView);
  viewsButton.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    view.viewsMenu(viewsButton);
  });
  bar.append(viewsButton);
  sep();
  const guidesButton = iconButton(ICONS.guides, tr('Show/hide guides'), () => {
    controller.toggleGuides();
    guidesButton.setAttribute('aria-pressed', String(controller.doc.guides.visible));
  });
  guidesButton.setAttribute('aria-pressed', 'true');
  bar.append(guidesButton, iconButton(ICONS.guidesDelete, tr('Delete all guides'), () => controller.deleteGuides()));
  sep();
  const materialsButton = iconButton(ICONS.materials, tr('Materials (colours and textures)'), toggleMaterials);
  bar.append(materialsButton);
  sep();
  const style = iconButton(ICONS.styleTextured + MENU_CARET, tr('Style (click to change)'), () => view.styleMenu(style));
  style.classList.add('has-menu');
  bar.append(style);
  const projection = iconButton(ICONS.perspective, tr('Perspective (click for parallel projection)'), view.toggleProjection);
  bar.append(projection);
  sep();
  const scenes = iconButton(ICONS.scenes, tr('Scenes (saved views)'), view.toggleScenes);
  bar.append(scenes);
  const tags = iconButton(ICONS.tags, tr('Tags (layers): show and hide groups together'), view.toggleTags);
  bar.append(tags);
  const components = iconButton(ICONS.components, tr('Components in this design: select, place, replace and rename linked copies'), view.toggleComponents);
  bar.append(components);
  const history = iconButton(ICONS.history, tr('History: earlier versions of this design'), keep.toggleHistory);
  bar.append(history);
  sep();
  const support = iconButton(ICONS.heart, tr('Support VormCraft: a small donation helps pay for the website and upkeep'), showSupport);
  support.classList.add('support-button');
  bar.append(support);
  // In plain sight, and a globe, so it is found by someone who cannot read the language in use.
  const languageButton = iconButton(ICONS.language + MENU_CARET, language() === 'en' ? tr('Language') : `${tr('Language')} (Language)`, () => keep.language(languageButton));
  languageButton.classList.add('has-menu', 'language-button');
  bar.append(languageButton);
  bar.append(iconButton(ICONS.settings, tr('Settings (autosave, backups, graphics card, history, updates)'), keep.settings));
  const help = iconButton(ICONS.help, tr('Help: shortcuts, updates, report a problem, about'), () => keep.help(help));
  bar.append(help);
  // Hiding the top bar leaves a thin strip whose tab brings it back.
  const hide = iconButton(ICONS.collapseUp, tr('Hide the top bar (more room to model)'), view.toggleTopBar);
  hide.classList.add('toolbar-hide');
  const showBar = iconButton(ICONS.expandDown, tr('Show the top bar'), view.toggleTopBar);
  showBar.classList.add('toolbar-show');
  bar.append(hide, showBar);
  const viewButtons: ViewButtons = { views: viewsButton, style, projection, scenes, tags, components, history, library: libraryButton };
  fitToolbar(bar);
  return { undoButton, redoButton, materialsButton, viewButtons, driveButton };
}

/** Fit the top bar again (after its contents change width, such as the design's name). */
let refitToolbar = (): void => {};

/**
 * Keep the top bar on one row on narrower windows. Rather than guessing widths, it looks whether
 * the buttons wrap: if they do, the buttons with words (Import, Library, Shapes, Export) show only
 * their icons (their tooltips still say what they are); if they still wrap, the gaps and the
 * design's name get narrower. Below that it wraps as before.
 */
function fitToolbar(bar: HTMLElement): void {
  const wraps = () => {
    const tops = Array.from(bar.children).filter((c) => c.getClientRects().length > 0).map((c) => c.getBoundingClientRect().top);
    return tops.length > 1 && Math.max(...tops) - Math.min(...tops) > 16;
  };
  const fit = () => {
    bar.classList.remove('toolbar-compact', 'toolbar-compact-more');
    if (wraps()) bar.classList.add('toolbar-compact');
    if (wraps()) bar.classList.add('toolbar-compact-more');
  };
  refitToolbar = fit;
  let width = -1;
  // Only a change of width can change the wrapping (fitting changes the height, which would
  // otherwise call this again).
  new ResizeObserver(() => {
    if (bar.clientWidth === width) return;
    width = bar.clientWidth;
    fit();
  }).observe(bar);
}

/** Where a design saved for the first time went last time on this device ('computer' or 'drive'). */
const SAVE_TO_KEY = 'vormcraft.files.saveTo';

/**
 * The first Save of a new design, with Google Drive connected: this computer or Google Drive?
 * The place chosen last time is the main button.
 */
async function chooseSaveTarget(name: string, native: boolean): Promise<'computer' | 'drive' | null> {
  let last: string | null = null;
  try {
    last = localStorage.getItem(SAVE_TO_KEY);
  } catch {
    // Nothing remembered.
  }
  const computer = { label: native ? tr('This computer') : tr('This device (download)'), value: 'computer' as const };
  const drive = { label: tr('Google Drive'), value: 'drive' as const };
  const design = isUntitled(name) ? tr('this design') : `“${name}”`;
  const choice = await choiceDialog(tr('Save'), tr('Where should {design} be saved?\n\nYou can see where a design is saved by pointing at its name next to the logo, and save it somewhere else from the arrow beside Save.', { design }), last === 'drive' ? [computer, drive] : [drive, computer]);
  if (choice) {
    try {
      localStorage.setItem(SAVE_TO_KEY, choice);
    } catch {
      // Not remembered.
    }
  }
  return choice;
}

function iconButton(icon: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.className = 'icon-button';
  b.type = 'button';
  b.title = title;
  b.setAttribute('aria-label', title);
  b.innerHTML = icon;
  b.addEventListener('click', () => {
    onClick();
    b.blur(); // keep keyboard input going to the viewport / Measurements box
  });
  return b;
}

function textButton(icon: string, text: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = iconButton(icon, title, onClick);
  b.classList.add('with-text');
  b.append(Object.assign(document.createElement('span'), { textContent: text }));
  return b;
}

start().catch((err: unknown) => {
  console.error(err);
  document.getElementById('status-hint')!.textContent = tr('Failed to start: {reason}', { reason: err instanceof Error ? err.message : String(err) });
});
