import '@shared/i18n/all';
import type { MenuItemConstructorOptions } from 'electron';
import { describe, expect, it } from 'vitest';
import { effectiveKeybindings, type KeybindingOverrides } from '@shared/commands';
import { createTranslator, type Locale } from '@shared/i18n';
import { defaultSettings, type Settings } from '@shared/settings';
import { buildMenuTemplate } from '../../../src/main/menu/template';

interface Built {
  readonly template: MenuItemConstructorOptions[];
  readonly ran: string[];
  readonly set: [string, string][];
}

function build(
  options: {
    locale?: Locale;
    overrides?: KeybindingOverrides;
    isPackaged?: boolean;
    settings?: Partial<Settings>;
    hiddenCommands?: ReadonlySet<string>;
  } = {},
): Built {
  const ran: string[] = [];
  const set: [string, string][] = [];
  const template = buildMenuTemplate({
    t: createTranslator(options.locale ?? 'en').t,
    keybindings: effectiveKeybindings(options.overrides ?? {}),
    isPackaged: options.isPackaged ?? false,
    settings: { ...defaultSettings(), ...options.settings },
    runCommand: (id) => ran.push(id),
    setSetting: (key, value) => set.push([key, value]),
    ...(options.hiddenCommands ? { hiddenCommands: options.hiddenCommands } : {}),
  });
  return { template, ran, set };
}

const submenu = (item: MenuItemConstructorOptions | undefined): MenuItemConstructorOptions[] =>
  (item?.submenu ?? []) as MenuItemConstructorOptions[];

function find(
  items: readonly MenuItemConstructorOptions[],
  predicate: (item: MenuItemConstructorOptions) => boolean,
): MenuItemConstructorOptions | undefined {
  for (const item of items) {
    if (predicate(item)) return item;
    const nested = find(submenu(item), predicate);
    if (nested) return nested;
  }
  return undefined;
}

const byId = (built: Built, id: string): MenuItemConstructorOptions | undefined =>
  find(built.template, (item) => item.id === id);

function click(item: MenuItemConstructorOptions | undefined): void {
  // The click signature takes Electron objects we do not need in these handlers.
  (item?.click as (() => void) | undefined)?.();
}

describe('application menu', () => {
  it('has the standard macOS sections in order', () => {
    const { template } = build();
    expect(template.map((item) => item.label)).toEqual([
      'vTerminal',
      'File',
      'Edit',
      'View',
      'Editor',
      'Pane',
      'Terminal',
      'Window',
      'Help',
    ]);
    expect(template[7]?.role).toBe('window');
    expect(template[8]?.role).toBe('help');
  });

  it('is localised', () => {
    const { template } = build({ locale: 'cs' });
    expect(template.map((item) => item.label)).toEqual([
      'vTerminal',
      'Soubor',
      'Úpravy',
      'Zobrazení',
      'Editor',
      'Podokno',
      'Terminál',
      'Okno',
      'Nápověda',
    ]);
    expect(find(template, (item) => item.role === 'copy')?.label).toBe('Kopírovat');
    expect(find(template, (item) => item.id === 'pane.splitRight')?.label).toBe('Rozdělit vpravo');
  });

  it('never has leading, trailing or doubled separators', () => {
    for (const isPackaged of [false, true]) {
      for (const section of build({ isPackaged }).template) {
        const items = submenu(section);
        items.forEach((item, index) => {
          if (item.type !== 'separator') return;
          expect(index, `${String(section.label)} leading`).toBeGreaterThan(0);
          expect(index, `${String(section.label)} trailing`).toBeLessThan(items.length - 1);
          expect(items[index + 1]?.type, `${String(section.label)} double`).not.toBe('separator');
        });
      }
    }
  });

  it('shows default accelerators and reflects user overrides', () => {
    expect(byId(build(), 'pane.splitRight')?.accelerator).toBe('Command+D');
    expect(byId(build(), 'pane.toggleZoom')?.accelerator).toBe('Shift+Command+Return');
    const custom = build({ overrides: { 'pane.splitRight': 'Cmd+E', 'pane.splitDown': null } });
    expect(byId(custom, 'pane.splitRight')?.accelerator).toBe('Command+E');
    expect(byId(custom, 'pane.splitDown')).toBeDefined();
    expect(byId(custom, 'pane.splitDown')).not.toHaveProperty('accelerator');
  });

  it('puts quit items last in the app menu', () => {
    const app = submenu(build().template[0]);
    expect(app.slice(-2).map((item) => item.id)).toEqual(['app.quitAndEndSessions', 'app.quit']);
    expect(app[0]?.role).toBe('about');
    expect(app.some((item) => item.id === 'app.openSettings')).toBe(true);
  });

  it('offers "Check for Updates…" after About, or "Restart to Update" while one is ready', () => {
    const checking = submenu(
      build({ hiddenCommands: new Set(['app.restartToUpdate']) }).template[0],
    );
    expect(checking.slice(0, 3).map((item) => item.id ?? item.role ?? item.type)).toEqual([
      'about',
      'separator',
      'app.checkForUpdates',
    ]);
    expect(checking.find((item) => item.id === 'app.checkForUpdates')?.label).toBe(
      'Check for Updates…',
    );
    expect(checking.some((item) => item.id === 'app.restartToUpdate')).toBe(false);
    const ready = submenu(build({ hiddenCommands: new Set(['app.checkForUpdates']) }).template[0]);
    expect(ready[2]?.id).toBe('app.restartToUpdate');
    expect(ready.some((item) => item.id === 'app.checkForUpdates')).toBe(false);
    const cs = submenu(
      build({ locale: 'cs', hiddenCommands: new Set(['app.restartToUpdate']) }).template[0],
    );
    expect(cs[2]?.label).toBe('Vyhledat aktualizace…');
  });

  it('hides developer commands in packaged builds', () => {
    expect(byId(build({ isPackaged: false }), 'app.toggleDevTools')).toBeDefined();
    expect(byId(build({ isPackaged: true }), 'app.toggleDevTools')).toBeUndefined();
  });

  it('routes clicks to the command runner', () => {
    const built = build();
    click(byId(built, 'tab.new'));
    click(byId(built, 'app.quit'));
    expect(built.ran).toEqual(['tab.new', 'app.quit']);
  });

  it('offers appearance and language as radio items bound to settings', () => {
    const built = build({ settings: { 'appearance.colorScheme': 'dark', language: 'cs' } });
    const view = submenu(built.template[3]);
    const appearance = submenu(view.find((item) => item.label === 'Appearance'));
    expect(appearance.map((item) => [item.label, item.checked])).toEqual([
      ['Follow System', false],
      ['Light', false],
      ['Dark', true],
    ]);
    const language = submenu(view.find((item) => item.label === 'Language'));
    expect(language.map((item) => [item.label, item.checked])).toEqual([
      ['System Language', false],
      ['English', false],
      ['Čeština', true],
    ]);
    click(appearance[1]);
    click(language[1]);
    expect(built.set).toEqual([
      ['appearance.colorScheme', 'light'],
      ['language', 'en'],
    ]);
  });

  it('includes the edit roles so text fields support copy and paste', () => {
    const roles = submenu(build().template[2])
      .map((item) => item.role)
      .filter(Boolean);
    expect(roles).toEqual(['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll']);
  });

  it('has Find and Replace in Edit and the editor actions in their own menu', () => {
    const { template } = build();
    const edit = submenu(template[2]).map((item) => item.id ?? item.role ?? item.type);
    expect(edit.slice(-4)).toEqual([
      'edit.find',
      'edit.findNext',
      'edit.findPrevious',
      'edit.replace',
    ]);
    expect(byId(build(), 'edit.find')?.accelerator).toBe('Command+F');
    const editor = submenu(template[4]).flatMap((item) => (item.id ? [item.id] : []));
    expect(editor).toEqual([
      'editor.gotoLine',
      'editor.toggleWordWrap',
      'editor.openPreview',
      'editor.previewSideBySide',
      'editor.openChanges',
      'editor.copyPath',
      'editor.revealInFinder',
      'editor.revealInExplorer',
    ]);
    // View keeps one toggle per sidebar and no editor actions.
    const view = submenu(template[3]).flatMap((item) => (item.id ? [item.id] : []));
    expect(view.filter((id) => id.startsWith('editor.'))).toEqual([]);
    expect(view).toContain('view.toggleRightSidebar');
    expect(view).toContain('explorer.focus');
    expect(view).toContain('view.focusWorkspaces');
  });

  it('shows on/off settings as checkbox items', () => {
    const wrap = byId(build({ settings: { 'editor.wordWrap': true } }), 'editor.toggleWordWrap');
    expect(wrap?.type).toBe('checkbox');
    expect(wrap?.checked).toBe(true);
    const hidden = byId(
      build({ settings: { 'explorer.showHidden': false } }),
      'explorer.toggleHidden',
    );
    expect(hidden?.type).toBe('checkbox');
    expect(hidden?.checked).toBe(false);
  });

  it('lists explorer and go-to commands in submenus; focus-scoped keys are not registered globally', () => {
    const { template } = build();
    // A bare ⏎ means something only where the focus is; the menu shows the F2 alternative.
    const rename = find(template, (item) => item.id === 'explorer.rename');
    expect(rename?.accelerator).toBe('F2');
    expect(rename?.registerAccelerator).toBe(false);
    expect(find(template, (item) => item.id === 'terminal.restart')).not.toHaveProperty(
      'accelerator',
    );
    expect(find(template, (item) => item.id === 'explorer.refresh')).toBeDefined();
    expect(find(template, (item) => item.id === 'tab.goto3')?.accelerator).toBe('Command+3');
    expect(find(template, (item) => item.id === 'workspace.goto9')?.accelerator).toBe('Control+9');
    // Ordinary shortcuts stay real accelerators.
    expect(find(template, (item) => item.id === 'pane.splitRight')?.registerAccelerator).toBe(
      undefined,
    );
  });
});
