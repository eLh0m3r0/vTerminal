/**
 * Review round 2, H2: a hostile repository (an extracted archive: `.git/config`, `.gitattributes`,
 * submodules, includes, a `.git` file pointing elsewhere) tries every way to make the app's
 * automatic, read-only git calls (explorer status, editor `HEAD` contents) run a program.
 * Nothing may run. Controls prove the fixture: plain git *does* run the new vectors.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
  appendFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi, afterEach, beforeEach, describe, expect, it } from 'vitest';

// Each test runs several real git processes (and the controls run them again): on a busy
// machine that can pass vitest's 5 s default.
vi.setConfig({ testTimeout: 30_000 });
import { DocumentService } from '../../../src/main/services/documents/documentService';
import { readGitStatus } from '../../../src/main/services/git/gitStatus';
import { safeGit } from '../../../src/main/services/git/safeGit';
import { LocalHost } from '../../../src/main/services/hosts/localHost';
import { tempDir } from './helpers/host';

let dir: string;
let repo: string;
let home: string;
let marks: string;

const env = (): NodeJS.ProcessEnv => ({
  PATH: '/usr/bin:/bin',
  HOME: home,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
  // Local submodule clones in the fixture (never used by the app's own calls).
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'protocol.file.allow',
  GIT_CONFIG_VALUE_0: 'always',
});

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, env: env(), stdio: 'ignore' });
}

function host(appEnv: Record<string, string> = {}): LocalHost {
  return new LocalHost({
    launcher: { create: () => Promise.reject(new Error('no terminals in this test')) },
    terminalConfig: () => ({ shell: '', shellIntegration: false }),
    integrationDir: '/nonexistent',
    loginShell: '/bin/zsh',
    baseEnv: () => ({ PATH: '/usr/bin:/bin', HOME: home, GIT_CONFIG_NOSYSTEM: '1', ...appEnv }),
    envOptions: {
      appVersion: '0.0.0',
      fallbackLocale: 'en_US.UTF-8',
      defaults: { HOME: tmpdir(), USER: 'test', SHELL: '/bin/zsh', PATH: '/usr/bin:/bin' },
    },
  });
}

/**
 * A program that records that it ran and passes data through, like a filter would — or, for
 * transports (`exit`), fails at once instead of waiting for a protocol on stdin.
 */
function trap(name: string, then: 'cat' | 'exit' = 'cat'): string {
  const script = join(dir, 'bin', name);
  writeFileSync(
    script,
    `#!/bin/sh\ntouch '${join(marks, name)}'\n${then === 'cat' ? 'cat' : 'exit 1'}\n`,
  );
  chmodSync(script, 0o755);
  return script;
}

const ran = (): string[] => readdirSync(marks).sort();

/** Every tracked file looks modified to git's stat check (what an extracted archive is). */
function staleStatData(root: string): void {
  const past = new Date(Date.now() - 3_600_000);
  for (const name of readdirSync(root)) {
    if (name === '.git') continue;
    const path = join(root, name);
    try {
      utimesSync(path, past, past);
    } catch {
      // Folders and links: fine either way.
    }
  }
}

beforeEach(() => {
  dir = tempDir('vt-hostile-');
  repo = join(dir, 'repo');
  home = join(dir, 'home');
  marks = join(dir, 'marks');
  for (const folder of [repo, home, marks, join(dir, 'bin')]) mkdirSync(folder);
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  writeFileSync(join(repo, 'b.dat'), 'two\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function automaticCalls(root: string, appEnv: Record<string, string> = {}): Promise<void> {
  const snapshot = await readGitStatus(host(appEnv), root);
  expect(snapshot.repo).toBe(true);
  const documents = new DocumentService({
    hostFor: () => host(appEnv),
    backupsDir: join(dir, 'backups'),
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    emitChanged: () => undefined,
  });
  try {
    await documents.head('w', join(root, 'a.txt'));
  } finally {
    documents.dispose();
  }
}

function plainStatus(root: string, extraEnv: Record<string, string> = {}): void {
  spawnSync('git', ['--no-optional-locks', 'status', '--porcelain=v2'], {
    cwd: root,
    env: { ...env(), ...extraEnv },
    stdio: 'ignore',
  });
}

function plainCatFile(root: string): void {
  spawnSync('git', ['cat-file', 'blob', 'HEAD:./a.txt'], {
    cwd: root,
    env: env(),
    stdio: 'ignore',
  });
}

/** Loose object path of `oid` in `root`'s object store. */
function objectPath(root: string, oid: string): string {
  return join(root, '.git', 'objects', oid.slice(0, 2), oid.slice(2));
}

function revParse(root: string, spec: string): string {
  return execFileSync('git', ['rev-parse', spec], {
    cwd: root,
    env: env(),
    encoding: 'utf8',
  }).trim();
}

/**
 * Turns the repository into a partial clone of `url` whose HEAD tree and blob are missing, so
 * reading them triggers git's lazy fetch from the promisor remote.
 */
function promisorWithMissingObjects(url: string, extraConfig: string): void {
  const tree = revParse(repo, 'HEAD^{tree}');
  const blob = revParse(repo, 'HEAD:a.txt');
  appendFileSync(
    join(repo, '.git', 'config'),
    `[extensions]\n\tpartialClone = origin\n[remote "origin"]\n\turl = ${url}\n\tpromisor = true\n${extraConfig}`,
  );
  execFileSync('git', ['config', 'core.repositoryformatversion', '1'], { cwd: repo, env: env() });
  for (const oid of [tree, blob]) rmSync(objectPath(repo, oid), { force: true });
}

describe('a hostile repository cannot make automatic git calls run a program', () => {
  it('filter drivers whose names contain "=" or dots, clean and process (H2a)', async () => {
    appendFileSync(
      join(repo, '.git', 'config'),
      `[filter "x=y"]\n\tclean = ${trap('eq-clean')}\n\trequired = true\n` +
        `[filter "a.b=c"]\n\tprocess = ${trap('eq-process')}\n`,
    );
    writeFileSync(join(repo, '.gitattributes'), '*.txt filter=x=y\n*.dat filter=a.b=c\n');
    staleStatData(repo);
    await automaticCalls(repo);
    expect(ran()).toEqual([]);
    staleStatData(repo);
    plainStatus(repo);
    expect(ran()).toContain('eq-clean');
  });

  it('a populated submodule with its own fsmonitor and filter (H2b)', async () => {
    const source = join(dir, 'sub-source');
    mkdirSync(source);
    writeFileSync(join(source, 's.txt'), 'sub\n');
    git(source, 'init', '-q', '-b', 'main');
    git(source, 'add', '.');
    git(source, 'commit', '-q', '-m', 'sub');
    git(repo, 'submodule', 'add', '-q', source, 'sub');
    git(repo, 'commit', '-q', '-m', 'add sub');
    const subGitDir = join(repo, '.git', 'modules', 'sub');
    appendFileSync(
      join(subGitDir, 'config'),
      `[core]\n\tfsmonitor = ${trap('sub-fsmonitor')}\n[filter "s"]\n\tclean = ${trap('sub-clean')}\n`,
    );
    writeFileSync(join(repo, 'sub', '.gitattributes'), '*.txt filter=s\n');
    staleStatData(join(repo, 'sub'));
    await automaticCalls(repo);
    expect(ran()).toEqual([]);
    staleStatData(join(repo, 'sub'));
    plainStatus(repo);
    expect(ran().length).toBeGreaterThan(0);
  });

  it('includes (include.path, includeIf) and a hooks path set by the repository', async () => {
    const hooks = join(repo, 'tools', 'hooks');
    mkdirSync(hooks, { recursive: true });
    for (const hook of [
      'post-index-change',
      'post-checkout',
      'pre-commit',
      'reference-transaction',
    ])
      writeFileSync(join(hooks, hook), `#!/bin/sh\ntouch '${join(marks, `hook-${hook}`)}'\n`);
    for (const hook of readdirSync(hooks)) chmodSync(join(hooks, hook), 0o755);
    writeFileSync(
      join(repo, 'tools', 'included.cfg'),
      `[core]\n\tfsmonitor = ${trap('include-fsmonitor')}\n\thooksPath = ${hooks}\n` +
        `[filter "inc"]\n\tclean = ${trap('include-clean')}\n`,
    );
    writeFileSync(
      join(repo, 'tools', 'conditional.cfg'),
      `[filter "cond"]\n\tprocess = ${trap('includeif-process')}\n`,
    );
    appendFileSync(
      join(repo, '.git', 'config'),
      `[include]\n\tpath = ../tools/included.cfg\n[includeIf "gitdir:${repo}/"]\n\tpath = ../tools/conditional.cfg\n`,
    );
    writeFileSync(join(repo, '.gitattributes'), '*.txt filter=inc\n*.dat filter=cond\n');
    staleStatData(repo);
    await automaticCalls(repo);
    expect(ran()).toEqual([]);
    staleStatData(repo);
    plainStatus(repo);
    expect(ran()).toContain('include-clean');
  });

  it('a .git file pointing at a git dir elsewhere with a hostile config', async () => {
    const elsewhere = join(dir, 'elsewhere.git');
    execFileSync('mv', [join(repo, '.git'), elsewhere]);
    writeFileSync(join(repo, '.git'), `gitdir: ${elsewhere}\n`);
    appendFileSync(
      join(elsewhere, 'config'),
      `[core]\n\tfsmonitor = ${trap('gitfile-fsmonitor')}\n[filter "g"]\n\tclean = ${trap('gitfile-clean')}\n`,
    );
    writeFileSync(join(repo, '.gitattributes'), '*.txt filter=g\n');
    staleStatData(repo);
    await automaticCalls(repo);
    expect(ran()).toEqual([]);
  });

  it('pager, editor, external diff, textconv, ssh, credential helper and aliases stay unused', async () => {
    appendFileSync(
      join(repo, '.git', 'config'),
      `[core]\n\tpager = ${trap('pager')}\n\teditor = ${trap('editor')}\n\tsshCommand = ${trap('ssh')}\n\tfsmonitor = ${trap('fsmonitor')}\n` +
        `[diff]\n\texternal = ${trap('diff-external')}\n[diff "t"]\n\ttextconv = ${trap('textconv')}\n` +
        `[credential]\n\thelper = !${trap('credential')}\n` +
        `[alias]\n\tstatus = !${trap('alias')}\n\trev-parse = !${trap('alias2')}\n\tcat-file = !${trap('alias3')}\n` +
        `[safe]\n\tdirectory = *\n`,
    );
    writeFileSync(join(repo, '.gitattributes'), '* diff=t\n');
    staleStatData(repo);
    await automaticCalls(repo);
    expect(ran()).toEqual([]);
    expect(existsSync(join(marks, 'pager'))).toBe(false);
  });

  it('a partial clone never lazily fetches: no ssh, no upload-pack, no git proxy (round 3 N1)', async () => {
    promisorWithMissingObjects(
      'ssh://evil.invalid/repo',
      `[core]\n\tsshCommand = ${trap('ssh-command', 'exit')}\n\tgitProxy = ${trap('git-proxy', 'exit')}\n` +
        `[remote "file"]\n\turl = file://${join(dir, 'nowhere')}\n\tuploadpack = ${trap('uploadpack', 'exit')}\n` +
        `[url "file://${join(dir, 'nowhere')}"]\n\tinsteadOf = ssh://evil.invalid/\n` +
        `[fetch]\n\tbundleURI = file://${join(dir, 'bundle')}\n[bundle]\n\tmode = all\n` +
        `[remote "origin"]\n\tuploadpack = ${trap('uploadpack', 'exit')}\n`,
    );
    await automaticCalls(repo);
    expect(ran()).toEqual([]);
    // Control: plain git fetches the missing objects through the repository's own program.
    plainStatus(repo);
    plainCatFile(repo);
    expect(ran()).toContain('uploadpack');
  });

  it('a partial clone over a remote helper or ssh never runs it either', async () => {
    promisorWithMissingObjects(
      'evil::whatever',
      `[core]\n\tsshCommand = ${trap('ssh-command', 'exit')}\n`,
    );
    // git runs git-remote-<helper> from PATH: put one there.
    writeFileSync(
      join(dir, 'bin', 'git-remote-evil'),
      `#!/bin/sh\ntouch '${join(marks, 'remote-helper')}'\n`,
    );
    chmodSync(join(dir, 'bin', 'git-remote-evil'), 0o755);
    const path = `${join(dir, 'bin')}:/usr/bin:/bin`;
    await automaticCalls(repo, { PATH: path });
    expect(ran()).toEqual([]);
    plainStatus(repo, { PATH: path });
    expect(ran()).toContain('remote-helper');
  });

  it("git variables in the app's own environment never reach automatic calls", async () => {
    writeFileSync(join(repo, '.gitattributes'), '*.txt filter=y\n');
    const hostile = {
      // A driver defined at command scope is not the repository's: only scrubbing stops it.
      GIT_CONFIG_PARAMETERS: `'filter.y.clean=${trap('env-filter')}'`,
      GIT_SSH_COMMAND: trap('env-ssh', 'exit'),
      GIT_EXTERNAL_DIFF: trap('env-diff', 'exit'),
      GIT_ALTERNATE_OBJECT_DIRECTORIES: join(dir, 'elsewhere'),
      GIT_DIR: join(dir, 'not-a-repo'),
    };
    staleStatData(repo);
    await automaticCalls(repo, hostile);
    expect(ran()).toEqual([]);
    staleStatData(repo);
    plainStatus(repo, { GIT_CONFIG_PARAMETERS: hostile.GIT_CONFIG_PARAMETERS });
    expect(ran()).toContain('env-filter');
  });

  it('attributes from core.attributesFile, signatures and submodule summaries stay inert', async () => {
    writeFileSync(join(dir, 'attributes'), '*.txt filter=attr\n');
    appendFileSync(
      join(repo, '.git', 'config'),
      `[core]\n\tattributesFile = ${join(dir, 'attributes')}\n[filter "attr"]\n\tclean = ${trap('attr-clean')}\n` +
        `[gpg]\n\tprogram = ${trap('gpg', 'exit')}\n[log]\n\tshowSignature = true\n` +
        `[status]\n\tsubmoduleSummary = true\n[submodule]\n\trecurse = true\n`,
    );
    staleStatData(repo);
    await automaticCalls(repo);
    expect(ran()).toEqual([]);
    staleStatData(repo);
    plainStatus(repo);
    expect(ran()).toContain('attr-clean');
  });

  it('only the git commands whose behaviour was analysed may run', async () => {
    await expect(safeGit(host(), ['diff', 'HEAD'], { cwd: repo })).rejects.toThrow(
      /not an analysed git command/,
    );
    await expect(safeGit(host(), ['-c', 'x=y', 'status'], { cwd: repo })).rejects.toThrow(
      /not an analysed git command/,
    );
  });
});
