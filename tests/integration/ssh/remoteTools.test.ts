/** Git status, best-effort search and file listing through the SSH Host on the temp sshd. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Host } from '@shared/host/types';
import {
  hasRemoteProgram,
  parseMatches,
  remoteListFiles,
  remoteSearch,
} from '../../../src/main/services/ssh/remoteTools';
import type { SearchFileResult, SearchSummary } from '@shared/ipc/services/search';
import { RootWatchers } from '../../../src/main/services/fs/rootWatchers';
import { readGitStatus } from '../../../src/main/services/git/gitStatus';
import { globFilter } from '../../../src/main/services/search/grepResults';
import { SearchService } from '../../../src/main/services/search/searchService';
import { startSshd, type TestSshd } from '../../e2e/helpers/sshd';
import { waitFor } from '../helpers/daemon';
import { silentLogger, sshStack, type SshStack } from './helpers';

let sshd: TestSshd;
let stack: SshStack;
let repo: string;

/** The same host, but pretending that the given programs are not installed. */
function without(host: Host, missing: readonly string[]): Host {
  return {
    ...host,
    fs: host.fs,
    exec: (file, args, options) => {
      if (missing.includes(file)) return host.exec(`missing-${file}-vt`, [], options);
      if (args[1] === 'command -v "$1" >/dev/null 2>&1' && missing.includes(args[3] ?? ''))
        return host.exec('/bin/sh', ['-c', 'exit 1'], options);
      return host.exec(file, args, options);
    },
  };
}

beforeAll(async () => {
  sshd = await startSshd();
  stack = sshStack(sshd, 'cpt');
  await stack.connections.connect('vt-test');
  repo = join(sshd.remoteRoot, "repo with 'quotes'");
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'src', 'a.ts'), 'const needle = 1;\nconst other = 2;\n');
  writeFileSync(join(repo, 'src', 'b:colon.txt'), 'Needle in a file with a colon\n');
  writeFileSync(join(repo, 'ignored.log'), 'needle in an ignored file\n');
  writeFileSync(join(repo, '.gitignore'), '*.log\n');
  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['add', 'src/a.ts'], { cwd: repo });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x'], {
    cwd: repo,
  });
  writeFileSync(join(repo, 'src', 'a.ts'), 'changed needle\n');
});

afterAll(async () => {
  await stack.dispose();
  await sshd.stop();
});

describe('remote tools', () => {
  it('git status through the SSH host, and the degraded cases', async () => {
    const host = stack.host('vt-test');
    const status = await readGitStatus(host, repo);
    expect(status.repo).toBe(true);
    expect(status.dirty).toBe(true);
    expect(status.changes[join(repo, 'src', 'a.ts')]).toBe('modified');
    expect((await readGitStatus(host, sshd.remoteRoot)).repo).toBe(false);
    const missing = await readGitStatus(without(host, ['git']), repo);
    expect(missing).toMatchObject({ repo: false, gitMissing: true });
  });

  it('lists files with rg (gitignore honoured) or find, capped', async () => {
    const host = stack.host('vt-test');
    expect(await hasRemoteProgram(host, 'sh')).toBe(true);
    expect(await hasRemoteProgram(host, "no-such-'program")).toBe(false);
    const withRg = await remoteListFiles(host, repo);
    expect(withRg.tool).toBe('rg');
    expect([...withRg.files].sort()).toEqual(['.gitignore', 'src/a.ts', 'src/b:colon.txt']);
    const withFind = await remoteListFiles(without(host, ['rg']), repo);
    expect(withFind.tool).toBe('find');
    expect([...withFind.files].sort()).toEqual([
      '.gitignore',
      'ignored.log',
      'src/a.ts',
      'src/b:colon.txt',
    ]);
    const capped = await remoteListFiles(without(host, ['rg']), repo, 2);
    expect(capped).toMatchObject({ truncated: true });
    expect(capped.files.length).toBe(2);
  });

  it('searches with rg or grep, options and hostile queries passed as data', async () => {
    const host = stack.host('vt-test');
    const rg = await remoteSearch(host, repo, 'needle');
    expect(rg.tool).toBe('rg');
    expect(rg.matches.map((m) => `${m.path}:${m.line}`).sort()).toEqual([
      'src/a.ts:1',
      'src/b:colon.txt:1',
    ]);
    const grep = await remoteSearch(without(host, ['rg']), repo, 'needle');
    expect(grep.tool).toBe('grep');
    expect(grep.matches.map((m) => m.path).sort()).toEqual([
      'ignored.log',
      'src/a.ts',
      'src/b:colon.txt',
    ]);
    for (const tools of [[], ['rg']]) {
      const h = without(host, tools);
      expect(
        (await remoteSearch(h, repo, 'Needle', { caseSensitive: true })).matches.map((m) => m.path),
      ).toEqual(['src/b:colon.txt']);
      expect((await remoteSearch(h, repo, 'need', { wholeWord: true })).matches).toEqual([]);
      expect(
        (await remoteSearch(h, repo, 'ne+dle', { regex: true })).matches.length,
      ).toBeGreaterThan(0);
      expect((await remoteSearch(h, repo, 'ne+dle')).matches).toEqual([]);
      for (const hostile of [
        "'; touch /tmp/vt-pwned; '",
        '$(touch /tmp/vt-pwned)',
        '-rf',
        '--help',
      ])
        expect((await remoteSearch(h, repo, hostile)).matches).toEqual([]);
    }
    expect((await remoteSearch(host, repo, 'needle', { limit: 1 })).truncated).toBe(true);
    expect(await remoteSearch(host, repo, '')).toEqual({
      matches: [],
      tool: 'rg',
      truncated: false,
    });
  });

  it('the search service falls back to grep and find on hosts without rg, and says so', async () => {
    const host = without(stack.host('vt-test'), ['rg']);
    const summaries = new Map<string, SearchSummary>();
    const results = new Map<string, SearchFileResult[]>();
    const search = new SearchService({
      rgPath: '/nonexistent/rg',
      localHost: stack.host('vt-test'),
      env: () => ({}),
      logger: silentLogger,
      watchers: new RootWatchers(),
      sink: {
        results: (id, files) => results.set(id, [...(results.get(id) ?? []), ...files]),
        done: (id, summary) => summaries.set(id, summary),
        filesChanged: () => undefined,
      },
    });
    try {
      search.start('s1', host, repo, {
        text: 'Needle',
        caseSensitive: false,
        wholeWord: false,
        regex: false,
        include: '',
        exclude: '',
        useIgnoreFiles: true,
      });
      await waitFor(() => summaries.has('s1'), { timeoutMs: 20_000, what: 'grep fallback' });
      expect(summaries.get('s1')).toMatchObject({
        notice: { kind: 'grep-fallback' },
        files: 3,
        matches: 3,
      });
      const colon = results.get('s1')?.find((file) => file.path.endsWith('b:colon.txt'));
      expect(colon).toEqual({
        path: join(repo, 'src', 'b:colon.txt'),
        lines: [{ line: 1, column: 1, text: 'Needle in a file with a colon', ranges: [[0, 6]] }],
      });
      const list = await search.listFiles(host, repo);
      expect(list.tool).toBe('find');
      expect([...list.files].sort()).toContain('ignored.log');

      // Include/exclude globs apply to grep's results too; a broken regex is reported.
      const base = {
        text: 'needle',
        caseSensitive: false,
        wholeWord: false,
        regex: false,
        include: '',
        exclude: '',
        useIgnoreFiles: true,
      };
      search.start('s2', host, repo, { ...base, include: 'src', exclude: '*colon*' });
      search.start('s3', host, repo, { ...base, exclude: 'src' });
      search.start('s4', host, repo, { ...base, text: 'nee(dle', regex: true });
      await waitFor(() => ['s2', 's3', 's4'].every((id) => summaries.has(id)), {
        timeoutMs: 20_000,
        what: 'filtered grep searches',
      });
      expect(results.get('s2')?.map((file) => file.path)).toEqual([join(repo, 'src', 'a.ts')]);
      expect(results.get('s3')?.map((file) => file.path)).toEqual([join(repo, 'ignored.log')]);
      expect(summaries.get('s4')).toMatchObject({
        matches: 0,
        problem: { kind: 'invalid-pattern' },
      });
    } finally {
      search.dispose();
    }
  });

  it('grep: an excluded folder with more hits than the cap does not hide the others', async () => {
    const host = without(stack.host('vt-test'), ['rg']);
    const vendor = join(repo, 'vendor', 'lib');
    mkdirSync(vendor, { recursive: true });
    writeFileSync(join(vendor, 'big.js'), 'needle\n'.repeat(500));
    mkdirSync(join(repo, 'deep', 'vendor'), { recursive: true });
    writeFileSync(join(repo, 'deep', 'vendor', 'x.js'), 'needle\n'.repeat(500));
    try {
      for (const exclude of [['vendor'], ['deep/vendor/**', 'vendor/**']]) {
        const result = await remoteSearch(host, repo, 'needle', {
          exclude,
          filter: globFilter([], exclude),
          limit: 50,
        });
        expect(result.truncated).toBe(false);
        expect(new Set(result.matches.map((match) => match.path))).toEqual(
          new Set(['src/a.ts', 'src/b:colon.txt', 'ignored.log']),
        );
      }
      // The cap still holds for what is not excluded.
      const capped = await remoteSearch(host, repo, 'needle', { limit: 50 });
      expect(capped).toMatchObject({ truncated: true });
      expect(capped.matches).toHaveLength(50);
    } finally {
      execFileSync('rm', ['-rf', join(repo, 'vendor'), join(repo, 'deep')]);
    }
  });

  it('parses match lines', () => {
    expect(parseMatches('./a:b.txt\u00003:x: y\nbroken line\nz\u0000nope:t\n')).toEqual([
      { path: 'a:b.txt', line: 3, text: 'x: y' },
    ]);
  });
});
