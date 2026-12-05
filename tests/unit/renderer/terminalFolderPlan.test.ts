/**
 * How the explorer of a terminal-only workspace follows its terminal (SPEC §3.4): it stays put
 * while the shell is at or below the folder shown, re-roots only when the shell leaves it, and
 * does not ask again for a folder that was refused unless asked to.
 */
import { describe, expect, it } from 'vitest';
import {
  terminalFolderStep,
  type TerminalFolder,
  type TerminalTarget,
} from '../../../src/renderer/features/explorer/terminalFolderPlan';

const at = (cwd: string, sessionId = 's1'): TerminalTarget => ({ sessionId, cwd });
const ok = (root: string, cwd = root): TerminalFolder => ({ kind: 'ok', target: at(cwd), root });

describe('terminalFolderStep', () => {
  it('asks for the folder of the first terminal it sees', () => {
    expect(terminalFolderStep(undefined, at('/p'))).toBe('request');
    expect(terminalFolderStep({ kind: 'none' }, at('/p'))).toBe('request');
  });

  it('keeps the tree while the shell stays at or below its folder (any tab)', () => {
    expect(terminalFolderStep(ok('/p'), at('/p'))).toBe('keep');
    expect(terminalFolderStep(ok('/p'), at('/p/src/deep'))).toBe('keep');
    expect(terminalFolderStep(ok('/p'), at('/p/src', 's2'))).toBe('keep');
    expect(terminalFolderStep(ok('/p'), at('/p/src'), true)).toBe('keep');
  });

  it('re-roots when the shell leaves the folder', () => {
    expect(terminalFolderStep(ok('/p'), at('/'))).toBe('request');
    expect(terminalFolderStep(ok('/p'), at('/pp'))).toBe('request');
    expect(terminalFolderStep(ok('/p/src'), at('/p'))).toBe('request');
  });

  it('does not ask again for a refused or pending folder unless forced', () => {
    const refused: TerminalFolder = {
      kind: 'unavailable',
      target: at('/x'),
      reason: 'unconfirmed',
    };
    const broad: TerminalFolder = { kind: 'broad', target: at('/Users/me'), reason: 'home' };
    const pending: TerminalFolder = { kind: 'pending', target: at('/x') };
    expect(terminalFolderStep(refused, at('/x'))).toBe('keep');
    expect(terminalFolderStep(refused, at('/x'), true)).toBe('request');
    expect(terminalFolderStep(refused, at('/x', 's2'))).toBe('request');
    expect(terminalFolderStep(broad, at('/Users/me'))).toBe('keep');
    expect(terminalFolderStep(broad, at('/Users/me'), true)).toBe('request');
    expect(terminalFolderStep(broad, at('/Users/me/p'))).toBe('request');
    expect(terminalFolderStep(pending, at('/x'))).toBe('keep');
  });

  it('keeps a shown tree when the folder is momentarily unknown, else shows none', () => {
    expect(terminalFolderStep(ok('/p'), null)).toBe('keep');
    expect(terminalFolderStep(undefined, null)).toBe('clear');
    expect(terminalFolderStep({ kind: 'broad', target: at('/'), reason: 'disk' }, null)).toBe(
      'clear',
    );
  });
});
