/** Terminal tab titles (QA Q4): the program as a name, never the pty helper or a full path. */
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(globalThis, { window: { vterm: {}, vtermFiles: {} } });
});

import type { PaneItemOf } from '@shared/items';
import type { SessionInfo } from '@shared/protocol/messages';
import { programName, terminalTitle } from '../../../src/renderer/features/tabs/tabTitles';

const t = ((key: string) => key) as never;
const item: PaneItemOf<'terminal'> = {
  id: 'i',
  type: 'terminal',
  props: { sessionId: 's', cwd: '/work/demo-repo' },
};

function info(extra: Partial<SessionInfo>): SessionInfo {
  return {
    id: 's',
    pid: 1,
    file: '/bin/zsh',
    cols: 80,
    rows: 24,
    cwd: '/work/demo-repo',
    foreground: 'zsh',
    title: '',
    status: 'running',
    exitCode: null,
    exitSignal: null,
    lastCommandExit: null,
    restored: false,
    createdAt: 0,
    ...extra,
  };
}

describe('terminal titles', () => {
  it('name programs by their base name and ignore the pty helper', () => {
    expect(programName('/bin/zsh')).toBe('zsh');
    expect(programName('-zsh')).toBe('zsh');
    expect(programName('spawn-helper')).toBeNull();
    expect(programName('/opt/node_modules/node-pty/build/Release/spawn-helper')).toBeNull();
    expect(programName('')).toBeNull();
    expect(programName('vim')).toBe('vim');
  });

  it('show the folder for a shell, "program — folder" for anything else', () => {
    const home = '/Users/me';
    expect(terminalTitle(t, item, info({}), undefined, home)).toBe('demo-repo');
    expect(terminalTitle(t, item, info({ foreground: '/bin/zsh' }), undefined, home)).toBe(
      'demo-repo',
    );
    expect(terminalTitle(t, item, info({ foreground: 'spawn-helper' }), undefined, home)).toBe(
      'demo-repo',
    );
    expect(terminalTitle(t, item, info({ foreground: 'vim' }), undefined, home)).toBe(
      'vim — demo-repo',
    );
  });
});

describe('saved command terminals (SPEC §4.2)', () => {
  const saved: PaneItemOf<'terminal'> = {
    ...item,
    props: { ...item.props, savedCommand: { id: 'c1', name: 'trinity – Claude remote' } },
  };

  it('are named after the command, whatever runs or titles itself', () => {
    const home = '/Users/me';
    for (const extra of [{}, { foreground: 'ssh' }, { title: 'cc@trinity' }, { status: 'exited' }])
      expect(terminalTitle(t, saved, info(extra as Partial<SessionInfo>), undefined, home)).toBe(
        'trinity – Claude remote',
      );
  });

  it('an agent keeps its name and state, with the command name for the folder', () => {
    expect(
      terminalTitle(t, saved, info({}), { agent: 'claude', state: 'idle' } as never, '/Users/me'),
    ).toBe('Claude — trinity – Claude remote');
  });
});
