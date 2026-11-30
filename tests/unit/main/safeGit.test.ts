/**
 * Review finding #12: an opened folder's own git config must never make the app run a program
 * (fsmonitor, hooks, filter drivers), while the user's global filters (git-lfs) keep working.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi, afterEach, beforeEach, describe, expect, it } from 'vitest';

// Each test runs several real git processes (and the controls run them again): on a busy
// machine that can pass vitest's 5 s default.
vi.setConfig({ testTimeout: 30_000 });
import { LocalHost } from '../../../src/main/services/hosts/localHost';
import { readGitStatus } from '../../../src/main/services/git/gitStatus';
import {
  configEnv,
  filterDriver,
  filterOverrides,
  parseScopedConfig,
  SAFE_GIT_CONFIG,
} from '../../../src/main/services/git/safeGit';
import { isIsolatedEnvName } from '@shared/host/types';
import { DocumentService } from '../../../src/main/services/documents/documentService';
import { tempDir } from './helpers/host';

let dir: string;
let repo: string;
let home: string;

function gitEnv(): NodeJS.ProcessEnv {
  return {
    PATH: '/usr/bin:/bin',
    HOME: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@example.invalid',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@example.invalid',
  };
}

function git(...args: string[]): void {
  execFileSync('git', args, { cwd: repo, env: gitEnv(), stdio: 'ignore' });
}

function host(): LocalHost {
  return new LocalHost({
    launcher: { create: () => Promise.reject(new Error('no terminals in this test')) },
    terminalConfig: () => ({ shell: '', shellIntegration: false }),
    integrationDir: '/nonexistent',
    loginShell: '/bin/zsh',
    baseEnv: gitEnv,
    envOptions: {
      appVersion: '0.0.0',
      fallbackLocale: 'en_US.UTF-8',
      defaults: { HOME: tmpdir(), USER: 'test', SHELL: '/bin/zsh', PATH: '/usr/bin:/bin' },
    },
  });
}

/** A shell script that leaves a marker file when it runs. */
function trap(name: string): string {
  const script = join(dir, `${name}.sh`);
  writeFileSync(script, `#!/bin/sh\ntouch '${join(dir, `RAN-${name}`)}'\ncat\n`);
  chmodSync(script, 0o755);
  return script;
}

function ran(name: string): boolean {
  return existsSync(join(dir, `RAN-${name}`));
}

/** Makes git re-hash every tracked file (what an extracted archive looks like). */
function staleStatData(): void {
  const past = new Date(Date.now() - 3_600_000);
  for (const file of ['a.txt', 'b.bin']) utimesSync(join(repo, file), past, past);
}

beforeEach(() => {
  dir = tempDir('vt-safegit-');
  repo = join(dir, 'repo');
  home = join(dir, 'home');
  mkdirSync(repo);
  mkdirSync(home);
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  writeFileSync(join(repo, 'b.bin'), 'two\n');
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('git hardening', () => {
  it('never runs a repository-defined fsmonitor, hook or filter driver', async () => {
    const config = join(repo, '.git', 'config');
    writeFileSync(
      config,
      `${readFileSync(config, 'utf8')}` +
        `[core]\n\tfsmonitor = ${trap('fsmonitor')}\n` +
        `[filter "evil.driver"]\n\tclean = ${trap('clean')}\n\trequired = true\n` +
        `[filter "proc"]\n\tprocess = ${trap('process')}\n`,
    );
    writeFileSync(join(repo, '.gitattributes'), '*.txt filter=evil.driver\n*.bin filter=proc\n');
    mkdirSync(join(repo, '.git', 'hooks'), { recursive: true });
    for (const hook of ['post-index-change', 'post-checkout', 'pre-commit'])
      writeFileSync(
        join(repo, '.git', 'hooks', hook),
        `#!/bin/sh\ntouch '${join(dir, 'RAN-hook')}'\n`,
      );
    for (const hook of ['post-index-change', 'post-checkout', 'pre-commit'])
      chmodSync(join(repo, '.git', 'hooks', hook), 0o755);
    staleStatData();

    const snapshot = await readGitStatus(host(), repo);
    expect(snapshot.repo).toBe(true);
    expect(snapshot.error).toBeUndefined();
    const documents = new DocumentService({
      hostFor: () => host(),
      backupsDir: join(dir, 'backups'),
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
      emitChanged: () => undefined,
    });
    expect((await documents.head('w', join(repo, 'a.txt'))).kind).toBe('text');
    documents.dispose();

    expect(ran('fsmonitor')).toBe(false);
    expect(ran('clean')).toBe(false);
    expect(ran('process')).toBe(false);
    expect(ran('hook')).toBe(false);

    // Control: the same repository *does* run them without the hardening.
    staleStatData();
    spawnSync('git', ['--no-optional-locks', 'status', '--porcelain=v2'], {
      cwd: repo,
      env: gitEnv(),
      stdio: 'ignore',
    });
    expect(ran('fsmonitor')).toBe(true);
    expect(ran('clean')).toBe(true);
    expect(ran('process')).toBe(true);
  });

  it("keeps the user's global filter drivers (git-lfs lives in ~/.gitconfig)", async () => {
    writeFileSync(join(home, '.gitconfig'), `[filter "lfs"]\n\tclean = ${trap('global')}\n`);
    writeFileSync(join(repo, '.gitattributes'), '*.bin filter=lfs\n');
    staleStatData();
    await readGitStatus(host(), repo);
    expect(ran('global')).toBe(true);
  });

  it('builds overrides per driver, including names with dots and "="', () => {
    expect(
      ['filter.lfs.clean', 'filter.a.b.clean', 'filter.x=y.process', 'core.x'].map(filterDriver),
    ).toEqual(['lfs', 'a.b', 'x=y', null]);
    expect(filterOverrides(['x=y'])).toEqual([
      ['filter.x=y.clean', ''],
      ['filter.x=y.smudge', ''],
      ['filter.x=y.process', ''],
      ['filter.x=y.required', 'false'],
    ]);
    expect(
      parseScopedConfig(
        'global\0filter.lfs.clean\0local\0filter.evil.clean\0worktree\0filter.wt.process\0command\0vterm.envprobe\0',
      ),
    ).toEqual({ drivers: ['evil', 'wt'], envHonoured: true });
    expect(parseScopedConfig('local\0filter.a=b.clean\0').envHonoured).toBe(false);
    // Keys travel verbatim in the environment (git cannot split them at "=").
    expect(configEnv([['filter.x=y.clean', '']])).toMatchObject({
      GIT_CONFIG_COUNT: '7',
      GIT_CONFIG_KEY_0: 'core.fsmonitor',
      GIT_CONFIG_VALUE_0: 'false',
      GIT_CONFIG_KEY_1: 'core.hooksPath',
      GIT_CONFIG_VALUE_1: '/dev/null',
      GIT_CONFIG_KEY_3: 'protocol.allow',
      GIT_CONFIG_VALUE_3: 'never',
      GIT_CONFIG_KEY_6: 'filter.x=y.clean',
      GIT_CONFIG_VALUE_6: '',
      GIT_NO_LAZY_FETCH: '1',
    });
    expect(SAFE_GIT_CONFIG).toEqual([
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.pager=cat',
      '-c',
      'protocol.allow=never',
      '-c',
      'status.submoduleSummary=false',
      '-c',
      'submodule.recurse=false',
    ]);
  });
});

describe('the isolated git environment', () => {
  it('passes what locates the global config, nothing that comes from a repository or a command', () => {
    for (const name of ['XDG_CONFIG_HOME', 'GIT_CONFIG_GLOBAL', 'HOME', 'LC_ALL'])
      expect(isIsolatedEnvName(name), name).toBe(true);
    for (const name of [
      'GIT_DIR',
      'GIT_CONFIG_PARAMETERS',
      'GIT_CONFIG_COUNT',
      'GIT_CONFIG_SYSTEM',
      'GIT_SSH_COMMAND',
      'GIT_EXTERNAL_DIFF',
      'XDG_DATA_HOME',
    ])
      expect(isIsolatedEnvName(name), name).toBe(false);
  });
});
