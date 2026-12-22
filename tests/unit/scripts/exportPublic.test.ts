/**
 * scripts/export-public.mjs: what the public export leaves out, what it rewrites, and the leak
 * gate that must fail the export on any hit. Fixtures are built from pieces, because this file is
 * exported too and the gate scans it like every other file.
 */
import { describe, expect, it } from 'vitest';
import {
  DENY,
  EXCLUDE,
  GATE_EXEMPT,
  brokenLinks,
  dropLinksToExcluded,
  gate,
  globToRegExp,
  isBinary,
  isExcluded,
  linkTargets,
  resolveLink,
  rewriteFile,
  scanText,
  sha256,
  withoutPlaceholderHomes,
  withoutRepositorySlug,
  wordsOf,
  type DenyRule,
} from '../../../scripts/export-public.mjs';

const join = (...parts: string[]): string => parts.join('');
const OWNER_FIRST = join('Vac', 'lav');
const OWNER_FIRST_CS = join('Vá', 'clav');
const OWNER_LAST = join('Mud', 'ra');
const HANDLE = join('eLh0', 'm3r0');
const NOTES = join('docs/', 'reviews');
const LOG = join('STATUS', '.md');

const rulesOf = (path: string, text: string): string[] =>
  scanText(path, text).map((hit) => hit.rule);

describe('exclusion', () => {
  it('globs match whole paths: * within a folder, ** across folders', () => {
    expect(globToRegExp('docs/*.md').test('docs/SPEC.md')).toBe(true);
    expect(globToRegExp('docs/*.md').test('docs/a/SPEC.md')).toBe(false);
    expect(globToRegExp('docs/x/**').test('docs/x/a/b.png')).toBe(true);
    expect(globToRegExp('**/*.md').test('README.md')).toBe(true);
    expect(globToRegExp('**/*.md').test('docs/ARCHITECTURE.md')).toBe(true);
    expect(globToRegExp('docs/a.md').test('docs/aXmd')).toBe(false);
  });

  it('keeps internal notes, the screenshot sets and agent worktrees out', () => {
    for (const path of [
      join('docs/STATUS', '.md'),
      join('docs/DESIGN-', 'REFERENCE.md'),
      join('docs/', 'briefs/COMMON.md'),
      join(NOTES, '/review-1-code.md'),
      'docs/screenshots/polish/workbench-dark-cs.png',
      '.claude/worktrees/x/package.json',
    ])
      expect(isExcluded(path), path).toBe(true);
    for (const path of [
      'README.md',
      'docs/ARCHITECTURE.md',
      'docs/DESIGN.md',
      'docs/images/workbench-dark.png',
      'src/main/index.ts',
      'tests/e2e/polish-screenshots.spec.ts',
    ])
      expect(isExcluded(path), path).toBe(false);
    expect(EXCLUDE.length).toBeGreaterThan(0);
  });
});

describe('rewrites', () => {
  it('finds Markdown link targets, images included, and resolves them against the file', () => {
    expect(linkTargets('See [a](docs/A.md) and ![b](../img/b.png "title").')).toEqual([
      'docs/A.md',
      '../img/b.png',
    ]);
    expect(resolveLink('docs/DESIGN.md', 'X.md')).toBe('docs/X.md');
    expect(resolveLink('docs/DESIGN.md', '../README.md#install')).toBe('README.md');
    expect(resolveLink('README.md', 'docs/My%20File.md')).toBe('docs/My File.md');
    expect(resolveLink('README.md', 'https://example.com/a.md')).toBeNull();
    expect(resolveLink('README.md', '#licence')).toBeNull();
  });

  it('drops the lines that link to excluded files and nothing else', () => {
    const text = [
      '# Design',
      '',
      '- Tokens are in `tokens.css`.',
      `- The study behind it: [notes](${join('DESIGN-', 'REFERENCE.md')}).`,
      '- More in [ARCHITECTURE](ARCHITECTURE.md).',
      '',
    ].join('\n');
    const result = dropLinksToExcluded(text, 'docs/DESIGN.md');
    expect(result.count).toBe(1);
    expect(result.text).toBe(
      [
        '# Design',
        '',
        '- Tokens are in `tokens.css`.',
        '- More in [ARCHITECTURE](ARCHITECTURE.md).',
        '',
      ].join('\n'),
    );
  });

  it('applies rewrites only to the files they name and counts them', () => {
    const text = `see [log](${LOG})\n`;
    expect(rewriteFile('docs/README.md', text).counts).toEqual({
      'drop Markdown lines that link to excluded files': 1,
    });
    expect(rewriteFile('src/a.ts', text)).toEqual({ text, counts: {} });
  });
});

describe('leak gate', () => {
  it("flags the owner's name except in LICENSE and the copyright line", () => {
    expect(rulesOf('README.md', `Written by ${OWNER_FIRST}.`)).toEqual(["owner's name"]);
    expect(rulesOf('README.md', `${OWNER_FIRST_CS.toLowerCase()}s-macbook`)).toEqual([
      "owner's name",
    ]);
    expect(rulesOf('src/a.ts', `// ${OWNER_LAST}`)).toEqual(["owner's name"]);
    expect(rulesOf('LICENSE', `Copyright (c) 2026 ${OWNER_FIRST_CS} ${OWNER_LAST}`)).toEqual([]);
    expect(rulesOf('README.md', `MIT © 2026 ${OWNER_FIRST_CS} ${OWNER_LAST}`)).toEqual([]);
    expect(rulesOf('README.md', `hello@${OWNER_FIRST.toLowerCase()}example.com`)).toEqual([
      "owner's name",
    ]);
  });

  it('allows the GitHub handle only as part of the repository slug', () => {
    const repo = `${HANDLE}/vTerminal`;
    expect(rulesOf('README.md', `[CI](https://github.com/${repo}/actions)`)).toEqual([]);
    expect(rulesOf('README.md', `![r](https://img.shields.io/github/v/release/${repo})`)).toEqual(
      [],
    );
    expect(rulesOf('docs/RELEASING.md', `gh run list -R ${repo}`)).toEqual([]);
    expect(rulesOf('README.md', `mail ${HANDLE.toLowerCase()}@example.com`)).toEqual([
      'GitHub handle outside the repository slug',
    ]);
    expect(rulesOf('README.md', `https://github.com/${HANDLE}/other`)).toEqual([
      'GitHub handle outside the repository slug',
    ]);
    expect(withoutRepositorySlug(`x ${repo}y`)).toContain(HANDLE);
  });

  it('allows placeholder home folders only', () => {
    for (const line of [
      "'/Users/me/My File.txt'",
      '/USERS/me on a case-insensitive volume',
      '/System/Volumes/Data/Users/me',
      "fitsSocketLimit(`/Users/${'x'.repeat(60)}/Library`)",
      "'/Users/someone/private'",
      '/Users/<me> is the home folder',
    ])
      expect(rulesOf('tests/a.test.ts', line), line).toEqual([]);
    expect(rulesOf('docs/A.md', join('/Us', 'ers/alice/project'))).toEqual(['home folder path']);
    expect(rulesOf('docs/A.md', join('/Us', 'ers/mel/x'))).toEqual(['home folder path']);
    expect(withoutPlaceholderHomes('/Users/me/x and /Users/meow')).toBe('/x and ');
  });

  it('flags internal paths, agent artefacts and secrets', () => {
    const cases: [string, string][] = [
      [`see ${NOTES}/review-1.md`, 'link to internal notes'],
      [join('docs/', 'briefs/COMMON.md'), 'link to internal notes'],
      [`as in ${LOG}`, 'internal status log'],
      [join('DESIGN-', 'REFERENCE'), 'design study'],
      [join('/private/tmp/claude-', '501/x'), 'agent scratch path'],
      [join('https://claude.ai/code/', 'session_01abc'), 'agent session link'],
      [join('-----BEGIN OPENSSH ', 'PRIVATE KEY-----'), 'private key'],
      [join('-----BEGIN ', 'PRIVATE KEY-----'), 'private key'],
      [join('token = gh', 'p_', 'a1'.repeat(18)), 'GitHub token'],
      [join('github', '_pat_', 'A'.repeat(30)), 'GitHub token'],
      [join('sk-', 'ant-', 'api03-', 'x'.repeat(20)), 'Anthropic key'],
      [join('AK', 'IA', 'ABCDEFGHIJKLMNOP'), 'AWS access key'],
      [join('xo', 'xb-', '1234567890-abc'), 'Slack token'],
      [join('VTERM_SIGNING_', 'P12_PASSWORD=', 'aB3dE6gH9jK2mN5p'), 'signing secret value'],
      [join('VTERM_SIGNING_', 'P12_BASE64: "', 'MIIKpAIBAzCCCm4GCSqGSIb3'), 'signing secret value'],
    ];
    for (const [line, rule] of cases) expect(rulesOf('src/a.ts', line), line).toEqual([rule]);
    // Reading the secret is fine.
    const read = join('VTERM_SIGNING_', 'P12_BASE64: ${{ secrets.VTERM_SIGNING_P12_BASE64 }}');
    expect(rulesOf('.github/workflows/release.yml', read)).toEqual([]);
  });

  it('refuses certificate and key files whatever they contain', () => {
    const files = [
      'vterminal-codesign.p12',
      'build/signing/identity.pfx',
      'scripts/signing/key.pem',
      'x/y/api.p8',
      'a.key',
      'cert.cer',
      'login.keychain-db',
    ].map((path) => ({ path, binary: true, text: '\x30\x82' }));
    expect(gate(files).map((hit) => [hit.path, hit.rule])).toEqual(
      files.map((file) => [file.path, 'key material file']),
    );
    expect(
      gate([{ path: 'scripts/signing/import-certificate.sh', binary: false, text: 'ok\n' }]),
    ).toEqual([]);
  });

  it('matches denied words by hash, case-insensitively and inside camelCase words', () => {
    const rule: DenyRule = { name: 'word', words: new Set([sha256('forbidden')]) };
    expect(scanText('a.md', 'A Forbidden thing', [rule], {})).toHaveLength(1);
    expect(scanText('a.md', 'the forbiddenApp and myForbidden', [rule], {})).toHaveLength(1);
    expect(scanText('a.md', 'not forbiddenly', [rule], {})).toHaveLength(0);
    // The report gives the place, never the word.
    expect(scanText('a.md', 'FORBIDDEN', [rule], {})[0]).toMatchObject({ line: 1, text: '' });
    expect(wordsOf('fooBar baz-QUX')).toEqual(new Set(['foobar', 'foo', 'bar', 'baz', 'qux']));
    const competitor = DENY.find((entry) => entry.name === 'competitor product name');
    expect(competitor?.words?.size).toBe(2);
    for (const hash of competitor?.words ?? []) expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('exempts only the export policy itself, and only from the rules it must spell', () => {
    expect(rulesOf('scripts/export-public.mjs', `'${join('docs/STATUS', '.md')}',`)).toEqual([]);
    expect(rulesOf('scripts/export-public.mjs', `// ${OWNER_FIRST}`)).toEqual(["owner's name"]);
    expect(Object.keys(GATE_EXEMPT)).toEqual(['scripts/export-public.mjs']);
  });

  it('reports every hit of a whole export, with broken relative links', () => {
    const files = [
      { path: 'README.md', binary: false, text: '![hero](docs/images/a.png)\n[gone](docs/B.md)' },
      { path: 'docs/images/a.png', binary: true, text: `\x89PNG\0${OWNER_LAST}` },
      { path: 'docs/A.md', binary: false, text: `x\n${NOTES}/y\n[up](../README.md)` },
      { path: 'src/ok.ts', binary: false, text: 'export const ok = 1;\n' },
    ];
    expect(gate(files).map((hit) => [hit.path, hit.line, hit.rule])).toEqual([
      ['README.md', 2, 'broken relative link'],
      ['docs/images/a.png', 1, "owner's name"],
      ['docs/A.md', 2, 'link to internal notes'],
    ]);
    expect(brokenLinks('docs/A.md', '[x](images)', (path) => path === 'docs/images')).toEqual([]);
  });

  it('tells binary files from text by a NUL byte', () => {
    expect(isBinary(new Uint8Array([0x89, 0x50, 0x00, 0x01]))).toBe(true);
    expect(isBinary(new TextEncoder().encode('plain text'))).toBe(false);
  });
});
