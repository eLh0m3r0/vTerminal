import { describe, expect, it } from 'vitest';
import {
  commandDescriptors,
  effectiveKeybindings,
  getCommand,
  type CommandDescriptor,
} from '@shared/commands';
import {
  eventCodeKey,
  eventKey,
  eventKeybindingIds,
  formatKeybinding,
  keybindingId,
  parseKeybinding,
  toAccelerator,
  type KeyEventLike,
} from '@shared/commands/keybinding';
import { createTranslator } from '@shared/i18n';

function event(partial: Partial<KeyEventLike> & { key: string; code: string }): KeyEventLike {
  return { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...partial };
}

describe('parseKeybinding', () => {
  it('parses modifiers in any order and case with all aliases', () => {
    const expected = { meta: true, ctrl: true, alt: true, shift: true, key: 'd' };
    expect(parseKeybinding('Cmd+Ctrl+Alt+Shift+D')).toEqual(expected);
    expect(parseKeybinding('shift+option+control+command+d')).toEqual(expected);
    expect(parseKeybinding('Meta+Opt+Ctrl+Shift+d')).toEqual(expected);
    expect(parseKeybinding('  Cmd + D ')).toEqual({
      meta: true,
      ctrl: false,
      alt: false,
      shift: false,
      key: 'd',
    });
  });

  it('parses named keys', () => {
    const keys: Record<string, string> = {
      Enter: 'Enter',
      Return: 'Enter',
      Esc: 'Escape',
      Escape: 'Escape',
      Tab: 'Tab',
      Space: ' ',
      Backspace: 'Backspace',
      Delete: 'Delete',
      Up: 'ArrowUp',
      ArrowDown: 'ArrowDown',
      Left: 'ArrowLeft',
      Right: 'ArrowRight',
      Home: 'Home',
      End: 'End',
      PageUp: 'PageUp',
      PageDown: 'PageDown',
      Plus: '+',
      F1: 'F1',
      f12: 'F12',
      F20: 'F20',
    };
    for (const [text, key] of Object.entries(keys))
      expect(parseKeybinding(`Cmd+${text}`)?.key, text).toBe(key);
  });

  it('parses punctuation and Cmd++ as Cmd+Plus', () => {
    for (const ch of ['=', '-', '[', ']', '\\', ';', "'", ',', '.', '/', '`', '0', '9']) {
      expect(parseKeybinding(`Cmd+${ch}`)?.key, ch).toBe(ch);
    }
    expect(parseKeybinding('Cmd++')).toEqual(parseKeybinding('Cmd+Plus'));
    expect(parseKeybinding('Enter')).toEqual({
      meta: false,
      ctrl: false,
      alt: false,
      shift: false,
      key: 'Enter',
    });
  });

  it('rejects invalid bindings', () => {
    for (const bad of [
      '',
      '   ',
      'Cmd+',
      'Cmd+Cmd+D',
      'Hyper+D',
      'Cmd+DD',
      'Cmd+F21',
      'Cmd+é',
      'Cmd+Shift',
      'Cmd++D',
      '+',
    ]) {
      expect(parseKeybinding(bad), bad).toBeNull();
    }
  });
});

describe('formatting', () => {
  it('formats in macOS order with symbols', () => {
    const f = (text: string): string =>
      formatKeybinding(parseKeybinding(text) ?? expect.unreachable());
    expect(f('Shift+Cmd+D')).toBe('⇧⌘D');
    expect(f('Cmd+Shift+Ctrl+Alt+Left')).toBe('⌃⌥⇧⌘←');
    expect(f('Shift+Cmd+Enter')).toBe('⇧⌘↩');
    expect(f('Cmd+Plus')).toBe('⌘+');
    expect(f('Cmd+,')).toBe('⌘,');
    expect(f('Ctrl+Tab')).toBe('⌃⇥');
    expect(f('Cmd+Space')).toBe('⌘Space');
  });

  it('builds Electron accelerators', () => {
    const a = (text: string): string =>
      toAccelerator(parseKeybinding(text) ?? expect.unreachable());
    expect(a('Shift+Cmd+D')).toBe('Shift+Command+D');
    expect(a('Alt+Cmd+Left')).toBe('Alt+Command+Left');
    expect(a('Ctrl+Cmd+Up')).toBe('Control+Command+Up');
    expect(a('Shift+Cmd+Enter')).toBe('Shift+Command+Return');
    expect(a('Cmd+Plus')).toBe('Command+Plus');
    expect(a('Cmd+=')).toBe('Command+=');
    expect(a('Ctrl+Shift+Tab')).toBe('Control+Shift+Tab');
    expect(a('Cmd+F5')).toBe('Command+F5');
  });

  it('keybindingId is unique per modifier set', () => {
    const ids = ['Cmd+D', 'Shift+Cmd+D', 'Ctrl+D', 'Alt+D', 'Ctrl+Alt+Shift+Cmd+D', 'D'].map(
      (text) => keybindingId(parseKeybinding(text) ?? expect.unreachable()),
    );
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('event matching', () => {
  it('canonicalises event keys', () => {
    expect(eventKey(event({ key: 'D', code: 'KeyD' }))).toBe('d');
    expect(eventKey(event({ key: 'ArrowUp', code: 'ArrowUp' }))).toBe('ArrowUp');
    expect(eventCodeKey(event({ key: 'x', code: 'KeyQ' }))).toBe('q');
    expect(eventCodeKey(event({ key: 'é', code: 'Digit0' }))).toBe('0');
    expect(eventCodeKey(event({ key: '1', code: 'Numpad1' }))).toBe('1');
    expect(eventCodeKey(event({ key: '{', code: 'BracketLeft' }))).toBe('[');
    expect(eventCodeKey(event({ key: 'Enter', code: 'NumpadEnter' }))).toBe('Enter');
    expect(eventCodeKey(event({ key: 'F1', code: 'F1' }))).toBeNull();
  });

  const id = (text: string): string => keybindingId(parseKeybinding(text) ?? expect.unreachable());

  it('modifiers are part of the binding id, so they must match exactly', () => {
    const ids = (e: Parameters<typeof eventKeybindingIds>[0]): string[] => eventKeybindingIds(e);
    expect(ids(event({ key: 'D', code: 'KeyD', metaKey: true, shiftKey: true }))).toContain(
      id('Shift+Cmd+D'),
    );
    expect(ids(event({ key: 'd', code: 'KeyD', metaKey: true }))).not.toContain(id('Shift+Cmd+D'));
    expect(
      ids(event({ key: 'D', code: 'KeyD', metaKey: true, shiftKey: true, altKey: true })),
    ).not.toContain(id('Shift+Cmd+D'));
  });

  it('matches the produced key before the physical position', () => {
    // QWERTZ: the key labelled Z sits where US has Y. ⌘Z must stay ⌘Z.
    const ids = eventKeybindingIds(event({ key: 'z', code: 'KeyY', metaKey: true }));
    expect(ids[0]).toBe(id('Cmd+Z'));
    expect(ids).toContain(id('Cmd+Y'));
    expect(ids.indexOf(id('Cmd+Z'))).toBeLessThan(ids.indexOf(id('Cmd+Y')));
  });

  it('falls back to the physical key when ⌥ changes event.key', () => {
    const ids = eventKeybindingIds(event({ key: '∫', code: 'KeyB', metaKey: true, altKey: true }));
    expect(ids).toContain(id('Alt+Cmd+B'));
  });

  it('matches ⌘0 on a Czech layout where the 0 key produces é', () => {
    expect(eventKeybindingIds(event({ key: 'é', code: 'Digit0', metaKey: true }))).toContain(
      id('Cmd+0'),
    );
  });

  it('matches shifted punctuation by position', () => {
    expect(
      eventKeybindingIds(event({ key: '{', code: 'BracketLeft', metaKey: true, shiftKey: true })),
    ).toContain(id('Shift+Cmd+['));
  });

  it('treats ⇧= producing + as Cmd+Plus', () => {
    const ids = eventKeybindingIds(
      event({ key: '+', code: 'Equal', metaKey: true, shiftKey: true }),
    );
    expect(ids).toContain(id('Cmd+Plus'));
    expect(ids).toContain(id('Shift+Cmd+='));
  });

  it('does not duplicate ids when key and code agree', () => {
    expect(eventKeybindingIds(event({ key: 'd', code: 'KeyD', metaKey: true }))).toEqual([
      id('Cmd+D'),
    ]);
  });
});

describe('command descriptors', () => {
  const en = createTranslator('en');

  it('ids are unique and resolvable', () => {
    const ids = commandDescriptors.map((command) => command.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const commandId of ids) expect(getCommand(commandId)?.id).toBe(commandId);
    expect(getCommand('nope')).toBeUndefined();
  });

  it('every default keybinding parses', () => {
    for (const command of commandDescriptors) {
      for (const text of command.keybindings)
        expect(parseKeybinding(text), `${command.id}: ${text}`).not.toBeNull();
    }
  });

  it('every title key exists in English', () => {
    for (const command of commandDescriptors) {
      const title = en.t(command.titleKey, command.titleParams);
      expect(title, command.id).not.toBe(command.titleKey);
      expect(title, command.id).not.toMatch(/\{\w+\}/);
    }
  });

  it('menu placements use known sections', () => {
    const sections = new Set([
      ...['app', 'file', 'edit', 'view', 'editor', 'pane', 'terminal', 'window', 'help'],
      ...['explorer', 'goTab', 'goWorkspace'],
    ]);
    for (const command of commandDescriptors)
      if (command.menu) expect(sections.has(command.menu.section), command.id).toBe(true);
  });

  it('every command is in the native menu, except the Edit menu roles it duplicates', () => {
    const editRoles = new Set([
      'terminal.copy',
      'terminal.paste',
      'terminal.selectAll',
      'explorer.cut',
      'explorer.copy',
      'explorer.paste',
      'explorer.selectAll',
      'explorer.undo',
      // View › Language lists the languages themselves.
      'palette.language',
    ]);
    expect(
      commandDescriptors
        .filter((command) => !command.menu && !editRoles.has(command.id))
        .map((c) => c.id),
    ).toEqual([]);
  });

  it('has the shortcuts the spec requires', () => {
    const binding = (commandId: string): string[] =>
      getCommand(commandId)?.keybindings.slice() ?? [];
    expect(binding('pane.splitRight')).toEqual(['Cmd+D']);
    expect(binding('pane.splitDown')).toEqual(['Shift+Cmd+D']);
    expect(binding('item.close')).toEqual(['Cmd+W']);
    expect(binding('pane.toggleZoom')).toEqual(['Shift+Cmd+Enter']);
    expect(binding('pane.focusLeft')).toEqual(['Alt+Cmd+Left']);
    expect(binding('pane.resizeDown')).toEqual(['Ctrl+Cmd+Down']);
    expect(binding('edit.find')).toEqual(['Cmd+F']);
    expect(binding('view.focusWorkspaces')).toEqual(['Ctrl+0']);
    expect(binding('explorer.focus')).toEqual(['Shift+Cmd+E']);
    expect(binding('terminal.clear')).toEqual(['Cmd+K']);
    expect(binding('terminal.previousPrompt')).toEqual(['Cmd+Up']);
    expect(binding('view.zoomIn')).toContain('Cmd+=');
    expect(binding('view.zoomOut')).toEqual(['Cmd+-']);
    expect(binding('view.zoomReset')).toEqual(['Cmd+0']);
    expect(binding('tab.goto1')).toEqual(['Cmd+1']);
    expect(binding('workspace.goto9')).toEqual(['Ctrl+9']);
  });

  it('when clauses only reference known context keys', () => {
    const keys = new Set([
      'terminalFocus',
      'activeTerminal',
      'activeEditor',
      'looseTerminal',
      'activeFile',
      'terminalExited',
      'textInputFocus',
      'findFocus',
      'hasWorkspace',
      'hasFolder',
      'hasTab',
      'multiplePanes',
      'paneZoomed',
      'explorerFocus',
    ]);
    for (const command of commandDescriptors) {
      for (const condition of command.when ?? [])
        expect(keys.has(condition.replace(/^!/, '')), command.id).toBe(true);
    }
  });
});

describe('effectiveKeybindings', () => {
  const commands: CommandDescriptor[] = [
    { id: 'a', titleKey: 'common.ok', keybindings: ['Cmd+A'] },
    { id: 'b', titleKey: 'common.ok', keybindings: ['Cmd+B', 'Cmd+Shift+B'] },
    { id: 'c', titleKey: 'common.ok', keybindings: [] },
  ];

  it('uses defaults without overrides', () => {
    const result = effectiveKeybindings({}, commands);
    expect(result.get('a')).toEqual([parseKeybinding('Cmd+A')]);
    expect(result.get('b')).toHaveLength(2);
    expect(result.get('c')).toEqual([]);
  });

  it('applies string, list and null overrides and skips invalid strings', () => {
    const result = effectiveKeybindings(
      { a: 'Cmd+E', b: null, c: ['Cmd+X', 'bogus', 'Alt+Y'], unknown: 'Cmd+Q' },
      commands,
    );
    expect(result.get('a')).toEqual([parseKeybinding('Cmd+E')]);
    expect(result.get('b')).toEqual([]);
    expect(result.get('c')).toEqual([parseKeybinding('Cmd+X'), parseKeybinding('Alt+Y')]);
    expect(result.has('unknown')).toBe(false);
  });

  it('defaults to the central command list', () => {
    expect(effectiveKeybindings({}).get('pane.splitRight')).toEqual([parseKeybinding('Cmd+D')]);
  });

  it('ignores inherited properties of the override object', () => {
    const overrides = Object.create({ a: null }) as Record<string, null>;
    expect(effectiveKeybindings(overrides, commands).get('a')).toHaveLength(1);
  });
});
