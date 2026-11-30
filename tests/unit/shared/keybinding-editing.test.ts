import { describe, expect, it } from 'vitest';
import { commandDescriptors, effectiveKeybindings, type CommandDescriptor } from '@shared/commands';
import {
  bindingFromEvent,
  conflictsFor,
  findConflicts,
  keybindingText,
  needsModifier,
  whenOverlap,
  withBindings,
} from '@shared/commands/editing';
import { keybindingId, parseKeybinding, type KeyEventLike } from '@shared/commands/keybinding';

const key = (overrides: Partial<KeyEventLike>): KeyEventLike => ({
  key: '',
  code: '',
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...overrides,
});

const command = (
  id: string,
  keybindings: string[],
  when?: CommandDescriptor['when'],
): CommandDescriptor => ({
  id,
  titleKey: 'commands.app.quit',
  keybindings,
  ...(when ? { when } : {}),
});

describe('keybinding text', () => {
  it('round-trips every default binding through settings syntax', () => {
    for (const descriptor of commandDescriptors) {
      for (const text of descriptor.keybindings) {
        const binding = parseKeybinding(text);
        expect(binding, text).not.toBeNull();
        if (!binding) continue;
        const back = parseKeybinding(keybindingText(binding));
        expect(back && keybindingId(back), text).toBe(keybindingId(binding));
      }
    }
    expect(keybindingText({ meta: true, ctrl: false, alt: false, shift: true, key: 'd' })).toBe(
      'Shift+Cmd+D',
    );
    expect(
      keybindingText({ meta: true, ctrl: true, alt: true, shift: false, key: 'ArrowLeft' }),
    ).toBe('Ctrl+Alt+Cmd+Left');
  });

  it('records shortcuts from key events, layout-independently', () => {
    // ⌥⌘A on macOS produces "å" — the physical key decides.
    const optA = bindingFromEvent(key({ key: 'å', code: 'KeyA', metaKey: true, altKey: true }));
    expect(optA && keybindingText(optA)).toBe('Alt+Cmd+A');
    const czechZero = bindingFromEvent(key({ key: 'é', code: 'Digit0', metaKey: true }));
    expect(czechZero && keybindingText(czechZero)).toBe('Cmd+0');
    const arrow = bindingFromEvent(key({ key: 'ArrowUp', code: 'ArrowUp', ctrlKey: true }));
    expect(arrow && keybindingText(arrow)).toBe('Ctrl+Up');
    const f5 = bindingFromEvent(key({ key: 'F5', code: 'F5' }));
    expect(f5 && keybindingText(f5)).toBe('F5');
    expect(bindingFromEvent(key({ key: 'Meta', code: 'MetaLeft', metaKey: true }))).toBeNull();
    expect(bindingFromEvent(key({ key: 'Dead', code: 'Unknown' }))).toBeNull();
  });

  it('requires a modifier for typing keys', () => {
    expect(needsModifier({ meta: false, ctrl: false, alt: false, shift: true, key: 'a' })).toBe(
      true,
    );
    expect(needsModifier({ meta: false, ctrl: false, alt: false, shift: false, key: 'F5' })).toBe(
      false,
    );
    expect(needsModifier({ meta: true, ctrl: false, alt: false, shift: false, key: 'a' })).toBe(
      false,
    );
  });
});

describe('conflicts', () => {
  const commands = [
    command('a.one', ['Cmd+K']),
    command('a.two', ['Cmd+K'], ['activeTerminal']),
    command('a.three', ['Cmd+K'], ['!activeTerminal']),
    command('a.four', ['Cmd+J']),
  ];

  it('respects contexts that cannot hold together', () => {
    expect(whenOverlap(['activeTerminal'], ['!activeTerminal'])).toBe(false);
    expect(whenOverlap(['hasTab'], ['activeTerminal'])).toBe(true);
    // Focus is in one place at a time; an exited terminal is a focused one.
    expect(whenOverlap(['explorerFocus'], ['terminalFocus'])).toBe(false);
    expect(whenOverlap(['explorerFocus', '!textInputFocus'], ['terminalExited'])).toBe(false);
    expect(whenOverlap(['explorerFocus'], ['activeTerminal'])).toBe(true);
    expect(whenOverlap(undefined, ['hasTab'])).toBe(true);
    const conflicts = findConflicts(commands, effectiveKeybindings({}, commands));
    const id = keybindingId(
      parseKeybinding('Cmd+K') ?? { meta: true, ctrl: false, alt: false, shift: false, key: 'k' },
    );
    expect(conflicts.get(id)?.sort()).toEqual(['a.one', 'a.three', 'a.two']);
    expect(conflicts.size).toBe(1);
  });

  it('names the commands a new binding would clash with', () => {
    const effective = effectiveKeybindings({}, commands);
    const cmdK = parseKeybinding('Cmd+K');
    if (!cmdK) throw new Error('parse');
    expect(conflictsFor('a.four', cmdK, commands, effective).sort()).toEqual([
      'a.one',
      'a.three',
      'a.two',
    ]);
    expect(conflictsFor('a.two', cmdK, commands, effective)).toEqual(['a.one']);
  });

  it('the shipped defaults have no conflicts', () => {
    const conflicts = findConflicts(commandDescriptors, effectiveKeybindings({}));
    expect([...conflicts.values()]).toEqual([]);
  });
});

describe('override records', () => {
  const split = command('pane.splitRight', ['Cmd+D']);

  it('stores only differences from the defaults', () => {
    expect(withBindings({}, split, ['Cmd+E'])).toEqual({ 'pane.splitRight': 'Cmd+E' });
    expect(withBindings({}, split, ['Cmd+E', 'Cmd+R'])).toEqual({
      'pane.splitRight': ['Cmd+E', 'Cmd+R'],
    });
    expect(withBindings({}, split, [])).toEqual({ 'pane.splitRight': null });
    expect(withBindings({ 'pane.splitRight': 'Cmd+E', other: null }, split, ['Command+D'])).toEqual(
      {
        other: null,
      },
    );
  });
});
