/**
 * Throw-away, user-level OpenSSH server for tests: random localhost port, freshly generated host
 * and user keys, its own sshd_config / authorized_keys / known_hosts and a client config (used
 * through VTERM_SSH_CONFIG) — all inside one temp directory. No root, no system configuration,
 * never ~/.ssh. `stop()` ends the server and every session process it started.
 *
 * Client aliases:
 *   vt-test      key auth, known host key (the normal case)
 *   vt-inc       same server, defined in an Include'd file
 *   vt-pass      passphrase-protected key (prompts in the terminal)
 *   vt-unknown   empty known_hosts (host key confirmation prompt; never auto-accepted)
 *   vt-changed   known_hosts with a different key (host key changed)
 *   vt-down      a port nobody listens on (connection refused)
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { userInfo } from 'node:os';
import { join } from 'node:path';

export const PASSPHRASE = 'vt-secret-passphrase';

export interface TestSshd {
  readonly dir: string;
  readonly port: number;
  /** Client config for VTERM_SSH_CONFIG / `ssh -F`. */
  readonly config: string;
  /** A directory to use as remote workspace root. */
  readonly remoteRoot: string;
  /** ZDOTDIR of remote zsh sessions (deterministic prompt). */
  readonly zdotdir: string;
  readonly user: string;
  /** PIDs of sshd's per-connection processes (to simulate a dropped connection). */
  connectionPids(): number[];
  /** Kills sshd's per-connection processes (a dropped connection); ones already gone are fine. */
  dropConnections(): void;
  stop(): Promise<void>;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === 'object') resolve(address.port);
        else reject(new Error('no port'));
      });
    });
  });
}

function keygen(path: string, passphrase = ''): string {
  execFileSync('/usr/bin/ssh-keygen', [
    '-q',
    '-t',
    'ed25519',
    '-N',
    passphrase,
    '-C',
    'vt-test',
    '-f',
    path,
  ]);
  return readFileSync(`${path}.pub`, 'utf8').trim();
}

/** All descendants of a process (sshd → sshd-session → shell → …). */
function descendants(root: number): number[] {
  let output: string;
  try {
    output = execFileSync('/bin/ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' });
  } catch {
    return [];
  }
  const children = new Map<number, number[]>();
  for (const line of output.split('\n')) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (!pid || ppid === undefined) continue;
    children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  }
  const out: number[] = [];
  const visit = (pid: number): void => {
    for (const child of children.get(pid) ?? []) {
      out.push(child);
      visit(child);
    }
  };
  visit(root);
  return out;
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export interface SshdOptions {
  /**
   * Puts a fake `tmux` on the remote PATH (none is installed on this machine): `-V` answers,
   * `new-session` prints its arguments and starts a login shell, everything else is logged to
   * `<dir>/tmux.log`.
   */
  readonly fakeTmux?: boolean;
  /** sshd's MaxSessions (sessions multiplexed over one connection; OpenSSH's default is 10). */
  readonly maxSessions?: number;
}

export async function startSshd(options: SshdOptions = {}): Promise<TestSshd> {
  // Short path: it shows up in socket paths of the processes under test.
  const dir = realpathSync(mkdtempSync('/tmp/vts-'));
  const user = userInfo().username;
  const hostKey = keygen(join(dir, 'host_key'));
  const otherHostKey = keygen(join(dir, 'other_host_key'));
  const userKey = keygen(join(dir, 'user_key'));
  const passKey = keygen(join(dir, 'pass_key'), PASSPHRASE);
  writeFileSync(join(dir, 'authorized_keys'), `${userKey}\n${passKey}\n`, { mode: 0o600 });
  const remoteRoot = join(dir, 'remote');
  mkdirSync(remoteRoot);
  const zdotdir = join(dir, 'zdotdir');
  mkdirSync(zdotdir);
  writeFileSync(
    join(zdotdir, '.zshrc'),
    [
      "PS1='remote:%~ %# '",
      'unsetopt PROMPT_SP',
      `HISTFILE=${join(zdotdir, '.zsh_history')}`,
      '',
    ].join('\n'),
  );
  const deadPort = await freePort();
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  if (options.fakeTmux) {
    writeFileSync(
      join(bin, 'tmux'),
      [
        '#!/bin/sh',
        'case "$1" in',
        '  -V) echo "tmux 3.4" ;;',
        '  new-session) echo "FAKE-TMUX $*"; exec /bin/zsh -l ;;',
        `  *) echo "$*" >> ${join(dir, 'tmux.log')} ;;`,
        'esac',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
  }

  for (let attempt = 0; ; attempt++) {
    const port = await freePort();
    writeFileSync(
      join(dir, 'sshd_config'),
      [
        `Port ${port}`,
        'ListenAddress 127.0.0.1',
        `HostKey ${join(dir, 'host_key')}`,
        `PidFile ${join(dir, 'sshd.pid')}`,
        `AuthorizedKeysFile ${join(dir, 'authorized_keys')}`,
        'UsePAM no',
        'StrictModes no',
        'PasswordAuthentication no',
        'KbdInteractiveAuthentication no',
        'PermitUserRC no',
        'PrintMotd no',
        'PrintLastLog no',
        `SetEnv ZDOTDIR=${zdotdir} PATH=${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
        'Subsystem sftp /usr/libexec/sftp-server',
        'LogLevel ERROR',
        ...(options.maxSessions !== undefined ? [`MaxSessions ${options.maxSessions}`] : []),
        '',
      ].join('\n'),
    );
    const known = (key: string): string =>
      `[127.0.0.1]:${port} ${key.split(' ').slice(0, 2).join(' ')}\n`;
    writeFileSync(join(dir, 'known_hosts'), known(hostKey));
    writeFileSync(join(dir, 'known_hosts_changed'), known(otherHostKey));
    writeFileSync(join(dir, 'known_hosts_empty'), '');
    const base = (knownHosts: string, identity = 'user_key', hostPort = port): string[] => [
      '  HostName 127.0.0.1',
      `  Port ${hostPort}`,
      `  User ${user}`,
      `  IdentityFile ${join(dir, identity)}`,
      '  IdentitiesOnly yes',
      '  IdentityAgent none',
      `  UserKnownHostsFile ${join(dir, knownHosts)}`,
      '  GlobalKnownHostsFile /dev/null',
      '  UpdateHostKeys no',
      '  LogLevel ERROR',
    ];
    writeFileSync(
      join(dir, 'included.conf'),
      ['Host vt-inc', ...base('known_hosts'), ''].join('\n'),
    );
    writeFileSync(
      join(dir, 'config'),
      [
        `Include ${join(dir, 'included.conf')}`,
        'Host vt-test',
        ...base('known_hosts'),
        'Host vt-pass',
        ...base('known_hosts', 'pass_key'),
        'Host vt-unknown',
        ...base('known_hosts_empty'),
        'Host vt-changed',
        ...base('known_hosts_changed'),
        'Host vt-down',
        ...base('known_hosts', 'user_key', deadPort),
        'Host *.wildcard !excluded',
        '  User nobody',
        'Match host never-matches',
        '  User ignored',
        '',
      ].join('\n'),
    );

    const child: ChildProcess = spawn(
      '/usr/sbin/sshd',
      ['-D', '-e', '-f', join(dir, 'sshd_config')],
      {
        stdio: ['ignore', 'ignore', 'pipe'],
      },
    );
    let log = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      log += chunk.toString('utf8');
    });
    const ready = await new Promise<boolean>((resolve) => {
      const deadline = setTimeout(() => {
        resolve(false);
      }, 5000);
      const probe = (): void => {
        if (child.exitCode !== null) {
          clearTimeout(deadline);
          resolve(false);
          return;
        }
        const socket = connect(port, '127.0.0.1');
        socket.once('connect', () => {
          socket.destroy();
          clearTimeout(deadline);
          resolve(true);
        });
        socket.once('error', () => {
          socket.destroy();
          setTimeout(probe, 25);
        });
      };
      probe();
    });
    if (!ready) {
      child.kill('SIGKILL');
      if (attempt < 3) continue;
      rmSync(dir, { recursive: true, force: true });
      throw new Error(`sshd did not start: ${log}`);
    }
    const sshdPid = child.pid as number;
    return {
      dir,
      port,
      config: join(dir, 'config'),
      remoteRoot,
      zdotdir,
      user,
      connectionPids: () => descendants(sshdPid).filter((pid) => alive(pid)),
      dropConnections: () => {
        for (const pid of descendants(sshdPid)) {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {
            // Exited between listing and killing (a busy machine): nothing left to drop.
          }
        }
      },
      stop: async () => {
        const tree = descendants(sshdPid);
        child.kill('SIGTERM');
        for (const pid of tree) {
          try {
            process.kill(pid, 'SIGTERM');
          } catch {
            // already gone
          }
        }
        const deadline = Date.now() + 5000;
        while ([sshdPid, ...tree].some(alive) && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        for (const pid of [sshdPid, ...tree].filter(alive)) process.kill(pid, 'SIGKILL');
        rmSync(dir, { recursive: true, force: true });
      },
    };
  }
}

/** ssh client processes (masters, mux clients) whose command line mentions `needle`. */
export function sshProcessesMentioning(needle: string): number[] {
  let output: string;
  try {
    output = execFileSync('/bin/ps', ['-A', '-o', 'pid=,command='], { encoding: 'utf8' });
  } catch {
    return [];
  }
  return output
    .split('\n')
    .filter((line) => line.includes(needle) && /\bssh\b/.test(line) && !line.includes('ps -A'))
    .map((line) => Number(line.trim().split(/\s+/)[0]))
    .filter((pid) => pid !== process.pid);
}
