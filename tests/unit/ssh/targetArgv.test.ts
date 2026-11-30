import { describe, expect, it } from 'vitest';
import {
  classifySshError,
  isInteractiveProblem,
  isSshReport,
  sshMessage,
} from '@shared/ssh/connection';
import { formatTarget, normalizeTarget, parseTarget } from '@shared/ssh/target';
import {
  backgroundMasterArgv,
  controlArgv,
  execArgv,
  sftpArgv,
  terminalArgv,
  type SshInvocation,
} from '../../../src/main/services/ssh/argv';
import { controlSocketPath, fitsSocketLimit } from '../../../src/main/services/ssh/controlDir';

describe('parseTarget', () => {
  it.each([
    ['host', { host: 'host' }],
    ['  alias-1.example.com ', { host: 'alias-1.example.com' }],
    ['me@host', { host: 'host', user: 'me' }],
    ['me@host:2222', { host: 'host', user: 'me', port: 2222 }],
    ['host:22', { host: 'host', port: 22 }],
    ['[::1]', { host: '::1' }],
    ['[::1]:2200', { host: '::1', port: 2200 }],
    ['u@[fe80::1%en0]:22', { host: 'fe80::1%en0', user: 'u', port: 22 }],
    ['first.last@host', { host: 'host', user: 'first.last' }],
  ])('%s', (input, target) => {
    expect(parseTarget(input)).toEqual({ ok: true, target });
  });

  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    ['-oProxyCommand=x', 'invalid-host'],
    ['host name', 'invalid-host'],
    ['host;rm', 'invalid-host'],
    ['host$(x)', 'invalid-host'],
    ['-l@host', 'invalid-user'],
    ['us er@host', 'invalid-user'],
    ['a@b@c', 'invalid-user'],
    ['host:0', 'invalid-port'],
    ['host:65536', 'invalid-port'],
    ['host:22x', 'invalid-port'],
    ['host:', 'invalid-port'],
    ['[::1', 'invalid-host'],
    ['[::1]x', 'invalid-host'],
    ['[nothex]', 'invalid-host'],
    ['ho\nst', 'invalid-host'],
  ])('rejects %j (%s)', (input, error) => {
    expect(parseTarget(input)).toEqual({ ok: false, error });
  });

  it('formats canonically and round-trips', () => {
    for (const text of ['host', 'me@host:2222', '[::1]:2200', 'u@[fe80::1]']) {
      const parsed = parseTarget(text);
      expect(parsed.ok && formatTarget(parsed.target)).toBe(text);
    }
    expect(normalizeTarget(' me@host ')).toBe('me@host');
    expect(normalizeTarget('bad host')).toBeNull();
  });
});

const invocation: SshInvocation = {
  target: { host: 'example', user: 'me', port: 2222 },
  configFile: '/tmp/test config',
  controlPath: '/tmp/vt/0123456789abcdef',
};

describe('ssh argv builder', () => {
  it('terminal: -tt, master-capable, keep-alives, destination after --', () => {
    const argv = terminalArgv(invocation, 'REMOTE');
    expect(argv).toEqual([
      '-tt',
      '-F',
      '/tmp/test config',
      '-o',
      'ControlPath=/tmp/vt/0123456789abcdef',
      '-o',
      'ServerAliveInterval=15',
      '-o',
      'ServerAliveCountMax=3',
      '-o',
      'ControlMaster=auto',
      '-o',
      'ControlPersist=600',
      '-o',
      'SendEnv=LANG',
      '-o',
      'SendEnv=LC_*',
      '-l',
      'me',
      '-p',
      '2222',
      '--',
      'example',
      'REMOTE',
    ]);
  });

  it('helpers join the master only, in batch mode, without a tty', () => {
    for (const argv of [execArgv(invocation, 'CMD'), sftpArgv(invocation)]) {
      expect(argv).toEqual(expect.arrayContaining(['BatchMode=yes', 'ControlMaster=no', '-T']));
      expect(argv).not.toContain('-tt');
    }
    expect(sftpArgv(invocation).slice(0, 1)).toEqual(['-s']);
    expect(sftpArgv(invocation).at(-1)).toBe('sftp');
    expect(execArgv(invocation, 'CMD').at(-1)).toBe('CMD');
  });

  it('background master never prompts', () => {
    const argv = backgroundMasterArgv(invocation);
    expect(argv.slice(0, 2)).toEqual(['-f', '-N']);
    expect(argv).toEqual(expect.arrayContaining(['BatchMode=yes', 'ControlMaster=yes']));
    expect(argv.join(' ')).not.toMatch(/StrictHostKeyChecking|accept-new/);
  });

  it('control commands', () => {
    expect(controlArgv(invocation, 'check').slice(0, 2)).toEqual(['-O', 'check']);
    expect(controlArgv(invocation, 'exit').slice(0, 2)).toEqual(['-O', 'exit']);
  });

  it('omits -F, -l and -p when not given', () => {
    const argv = execArgv({ ...invocation, configFile: null, target: { host: 'h' } }, 'x');
    expect(argv).not.toContain('-F');
    expect(argv).not.toContain('-l');
    expect(argv).not.toContain('-p');
  });

  it.each([
    [{ host: '-oProxyCommand=touch /tmp/pwned' }],
    [{ host: 'h', user: '-oX' }],
    [{ host: 'h h' }],
    [{ host: 'h', port: 0 }],
    [{ host: 'h', port: 1.5 }],
  ])('refuses unsafe targets %j', (target) => {
    expect(() => terminalArgv({ ...invocation, target }, 'x')).toThrow();
  });

  it('refuses control paths ssh would expand and relative config files', () => {
    expect(() => execArgv({ ...invocation, controlPath: '/tmp/%h' }, 'x')).toThrow();
    expect(() => execArgv({ ...invocation, controlPath: '~/x' }, 'x')).toThrow();
    expect(() => execArgv({ ...invocation, controlPath: '/tmp/a b' }, 'x')).toThrow();
    expect(() => execArgv({ ...invocation, configFile: 'relative' }, 'x')).toThrow();
  });
});

describe('control socket paths', () => {
  it('are short, stable per target+config and distinct otherwise', () => {
    const a = controlSocketPath('/d', 'host', null);
    expect(a).toMatch(/^\/d\/[0-9a-f]{16}$/);
    expect(controlSocketPath('/d', 'host', null)).toBe(a);
    expect(controlSocketPath('/d', 'other', null)).not.toBe(a);
    expect(controlSocketPath('/d', 'host', '/cfg')).not.toBe(a);
  });

  it('respects the 104-byte sun_path limit including ssh’s temp suffix', () => {
    expect(fitsSocketLimit('/Users/someone/Library/Application Support/vTerminal/run/ssh')).toBe(
      true,
    );
    expect(
      fitsSocketLimit(`/Users/${'x'.repeat(60)}/Library/Application Support/vTerminal/run/ssh`),
    ).toBe(false);
  });
});

describe('ssh error classification', () => {
  it.each([
    [
      '@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@\nHost key verification failed.',
      'host-key-changed',
    ],
    [
      'No ED25519 host key is known for [h]:22 and you have requested strict checking.\nHost key verification failed.',
      'host-key-unknown',
    ],
    ['user@h: Permission denied (publickey,password).', 'auth'],
    ['ssh: connect to host h port 22: Connection refused', 'unreachable'],
    ['ssh: Could not resolve hostname nope: nodename nor servname provided', 'unreachable'],
    ['ssh: connect to host h port 22: Operation timed out', 'unreachable'],
    ['kex_exchange_identification: read: Connection reset by peer', 'unreachable'],
    ['something odd', 'other'],
  ])('%s → %s', (stderr, problem) => {
    expect(classifySshError(stderr)).toBe(problem);
  });

  it('keeps the meaningful tail of the message', () => {
    expect(sshMessage('debug1: x\n\n  line one \nline two\n')).toBe('line one\nline two');
    expect(sshMessage('a\nb\nc\nd\ne\nf', 2)).toBe('e\nf');
    expect(isInteractiveProblem('auth')).toBe(true);
    expect(isInteractiveProblem('host-key-changed')).toBe(false);
  });
});

describe('isSshReport', () => {
  it.each([
    ['Connection to 127.0.0.1 closed by remote host.', true],
    ['client_loop: send disconnect: Broken pipe', true],
    ['ssh: connect to host h port 22: Connection refused', true],
    ['Shared connection to h closed.', true],
    ['Timeout, server h not responding.', true],
    ['remote:~/project % ', false],
    ['vim: connection closed', false],
    ['', false],
  ])('%j → %s', (line, expected) => {
    expect(isSshReport(line)).toBe(expected);
  });
});
