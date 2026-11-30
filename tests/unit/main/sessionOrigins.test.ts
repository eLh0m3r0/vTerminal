import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  classifyRecoveredSession,
  SessionOrigins,
} from '../../../src/main/services/sessions/origins';
import { tempDir } from './helpers/host';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

describe('SessionOrigins (where each SSH session came from)', () => {
  it('persists, forgets, stays bounded and ignores garbage entry by entry', () => {
    const file = join(tempDir('vt-origins-'), 'session-origins.json');
    const origins = new SessionOrigins(file, logger, 2);
    origins.record('a', { host: 'box', root: '/srv', tmux: false });
    origins.record('b', { host: 'box', root: '/srv/app', tmux: true });
    origins.record('c', { host: 'other', root: '/', tmux: false });
    origins.forget('c');
    const loaded = new SessionOrigins(file, logger, 2);
    loaded.load();
    expect([loaded.get('a'), loaded.get('b'), loaded.get('c')]).toEqual([
      undefined,
      { host: 'box', root: '/srv/app', tmux: true },
      undefined,
    ]);
    expect((JSON.parse(readFileSync(file, 'utf8')) as { version: number }).version).toBe(1);
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        sessions: {
          ok: { host: 'h', root: '/x', tmux: false },
          bad: { host: 'h', root: '/x/../y', tmux: false },
        },
      }),
    );
    const tampered = new SessionOrigins(file, logger);
    tampered.load();
    expect([tampered.get('ok')?.host, tampered.get('bad')]).toEqual(['h', undefined]);
    writeFileSync(file, 'not json');
    expect(() => new SessionOrigins(file, logger).load()).not.toThrow();
    tampered.clear();
    expect((JSON.parse(readFileSync(file, 'utf8')) as { sessions: unknown }).sessions).toEqual({});
  });
});

describe('what a session of a version-1 recovered workspace was', () => {
  it('its recorded SSH origin, else the program its snapshot names, else unknown', () => {
    const dir = tempDir('vt-classify-');
    const origins = new SessionOrigins(join(dir, 'session-origins.json'), logger);
    origins.record('ssh1', { host: 'app', root: '/srv', tmux: true });
    const header = (file: string) => `${JSON.stringify({ version: 2, id: 'x', file })}\nscreen`;
    writeFileSync(join(dir, 'zsh1.json'), header('/bin/zsh'));
    writeFileSync(join(dir, 'ssh2.json'), header('/usr/bin/ssh'));
    writeFileSync(join(dir, 'bad1.json'), '{ not json');
    expect(classifyRecoveredSession('ssh1', origins, dir)).toEqual({
      program: 'ssh',
      remote: true,
      host: 'app',
    });
    expect(classifyRecoveredSession('zsh1', origins, dir)).toEqual({
      program: 'zsh',
      remote: false,
    });
    // An SSH session whose host was never recorded: remote, of unknown host.
    expect(classifyRecoveredSession('ssh2', origins, dir)).toEqual({
      program: 'ssh',
      remote: true,
    });
    expect(classifyRecoveredSession('bad1', origins, dir)).toBeNull();
    expect(classifyRecoveredSession('none1', origins, dir)).toBeNull();
    expect(classifyRecoveredSession('../etc', origins, dir)).toBeNull();
  });
});
