import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  globPaths,
  hostPatternsMatch,
  matchPattern,
  nodeConfigIo,
  parseSshConfig,
  splitConfigLine,
  sshConfigLocation,
  type ConfigIo,
} from '../../../src/main/services/ssh/config';

function memoryIo(files: Record<string, string>, home = '/home/me'): ConfigIo {
  return {
    readFile: (path) => files[path] ?? null,
    glob: (pattern) =>
      globPaths(pattern, (dir) => {
        const prefix = dir.endsWith('/') ? dir : `${dir}/`;
        const names = new Set<string>();
        for (const path of Object.keys(files)) {
          if (path.startsWith(prefix)) names.add(path.slice(prefix.length).split('/')[0] as string);
        }
        return names.size > 0 ? [...names] : null;
      }),
    home,
  };
}

describe('splitConfigLine', () => {
  it.each([
    ['Host a b', ['Host', 'a', 'b']],
    ['  HostName   example.com  ', ['HostName', 'example.com']],
    ['Port=2222', ['Port', '2222']],
    ['Port = 2222', ['Port', '2222']],
    ['Port =2222', ['Port', '2222']],
    ['IdentityFile "~/My Keys/id"', ['IdentityFile', '~/My Keys/id']],
    ["IdentityFile '/a b'", ['IdentityFile', '/a b']],
    ['ProxyCommand ssh -W %h:%p "jump host"', ['ProxyCommand', 'ssh', '-W', '%h:%p', 'jump host']],
    ['# a comment', []],
    ['Host a # trailing comment', ['Host', 'a']],
    ['Host a#b', ['Host', 'a#b']],
    ['Escaped a\\ b', ['Escaped', 'a b']],
    ['Quoted "say \\"hi\\""', ['Quoted', 'say "hi"']],
    ['', []],
    ['\t\r', []],
  ])('%j', (line, words) => {
    expect(splitConfigLine(line)).toEqual(words);
  });
});

describe('patterns', () => {
  it('wildcards are case-insensitive', () => {
    expect(matchPattern('Web-1.Example.com', '*.example.com')).toBe(true);
    expect(matchPattern('web1', 'web?')).toBe(true);
    expect(matchPattern('web12', 'web?')).toBe(false);
    expect(matchPattern('anything', '*')).toBe(true);
  });

  it('negation excludes even when another pattern matches', () => {
    expect(hostPatternsMatch('db', ['*', '!db'])).toBe(false);
    expect(hostPatternsMatch('web', ['*', '!db'])).toBe(true);
    expect(hostPatternsMatch('web', ['!db'])).toBe(false);
  });
});

describe('parseSshConfig', () => {
  it('lists concrete aliases with their effective values (first value wins)', () => {
    const io = memoryIo({
      '/home/me/.ssh/config': [
        'User globaluser',
        'Host prod staging',
        '  HostName %h.example.com',
        '  Port 2200',
        'host *.internal !blocked.internal',
        '  user internal',
        'HOST db.internal',
        '  HostName 10.0.0.5',
        'Host * ',
        '  Port 22',
        '  User fallback',
      ].join('\n'),
    });
    expect(parseSshConfig('/home/me/.ssh/config', io, '/home/me/.ssh')).toEqual([
      {
        alias: 'prod',
        hostName: 'prod.example.com',
        user: 'globaluser',
        port: 2200,
        file: '/home/me/.ssh/config',
      },
      {
        alias: 'staging',
        hostName: 'staging.example.com',
        user: 'globaluser',
        port: 2200,
        file: '/home/me/.ssh/config',
      },
      {
        alias: 'db.internal',
        hostName: '10.0.0.5',
        user: 'globaluser',
        port: 22,
        file: '/home/me/.ssh/config',
      },
    ]);
  });

  it('after an Include the including Host block continues (round 2 Low, config.ts:181)', () => {
    const io = memoryIo({
      '/home/me/.ssh/config': [
        'Host alpha',
        '  Include other.conf',
        '  HostName alpha.example',
        '  User alice',
      ].join('\n'),
      '/home/me/.ssh/other.conf': 'Host beta\n  HostName beta.example\n  User bob',
    });
    const hosts = parseSshConfig('/home/me/.ssh/config', io, '/home/me/.ssh');
    expect(hosts.map((host) => [host.alias, host.hostName, host.user])).toEqual([
      ['alpha', 'alpha.example', 'alice'],
      ['beta', 'beta.example', 'bob'],
    ]);
  });

  it('follows Include with ~, relative paths and globs; skips Match blocks; survives cycles', () => {
    const io = memoryIo({
      '/home/me/.ssh/config': [
        'Include config.d/*.conf ~/extra/one',
        'Match host matched',
        '  Include never.conf',
        'Host after-match',
        'Include config',
      ].join('\n'),
      '/home/me/.ssh/config.d/a.conf': 'Host alpha\n  User a',
      '/home/me/.ssh/config.d/b.conf': 'Host beta\nInclude ../config',
      '/home/me/.ssh/config.d/.hidden.conf': 'Host hidden',
      '/home/me/.ssh/config.d/notes.txt': 'Host notes',
      '/home/me/.ssh/never.conf': 'Host never',
      '/home/me/extra/one': 'Host "quoted-alias"',
    });
    expect(parseSshConfig('/home/me/.ssh/config', io, '/home/me/.ssh').map((h) => h.alias)).toEqual(
      ['alpha', 'beta', 'quoted-alias', 'after-match'],
    );
  });

  it('ignores aliases that are not valid destinations and missing files', () => {
    const io = memoryIo({ '/c': 'Host ok -bad a,b "with space"\nInclude /missing/*' });
    expect(parseSshConfig('/c', io, '/').map((h) => h.alias)).toEqual(['ok']);
    expect(parseSshConfig('/nope', io, '/')).toEqual([]);
  });

  it('stops at the include depth limit', () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 20; i++) files[`/c${i}`] = `Host h${i}\nInclude /c${i + 1}`;
    const aliases = parseSshConfig('/c0', memoryIo(files), '/').map((h) => h.alias);
    expect(aliases.length).toBe(17);
  });
});

describe('real files', () => {
  let dir: string;
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'vt-sshcfg-')));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('globs on disk and reads files read-only', () => {
    mkdirSync(join(dir, 'd'));
    writeFileSync(join(dir, 'd', 'x.conf'), 'Host x');
    writeFileSync(join(dir, 'd', 'y.conf'), 'Host y');
    writeFileSync(join(dir, 'config'), `Include ${dir}/d/*.conf`);
    expect(parseSshConfig(join(dir, 'config'), nodeConfigIo, dir).map((h) => h.alias)).toEqual([
      'x',
      'y',
    ]);
  });

  it('VTERM_SSH_CONFIG overrides ~/.ssh/config (and is passed to ssh as -F)', () => {
    expect(sshConfigLocation({ VTERM_SSH_CONFIG: '/t/config' }, '/home/me')).toEqual({
      file: '/t/config',
      override: '/t/config',
      baseDir: '/t',
    });
    expect(sshConfigLocation({}, '/home/me')).toEqual({
      file: '/home/me/.ssh/config',
      override: null,
      baseDir: '/home/me/.ssh',
    });
    expect(sshConfigLocation({ VTERM_SSH_CONFIG: 'relative' }, '/h').override).toBeNull();
  });
});
