/**
 * scripts/release-notes.mjs: the GitHub Release text is the CHANGELOG entry, the Installing
 * sections of both READMEs and the checksum — and the real files carry what it needs.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  INSTALL_END,
  INSTALL_START,
  between,
  changelogEntry,
  demote,
  releaseNotes,
} from '../../../scripts/release-notes.mjs';

const CHANGELOG = [
  '# Changelog',
  '',
  '## [0.2.0] — 2027-01-02',
  '',
  '- New thing.',
  '',
  '## [0.1.0] — 2026-11-30',
  '',
  '- First release.',
  '',
].join('\n');

const readme = (body: string): string => `# X\n\n${INSTALL_START}\n\n${body}\n\n${INSTALL_END}\n`;

describe('release notes', () => {
  it('takes exactly the entry of the version', () => {
    expect(changelogEntry(CHANGELOG, '0.2.0')).toBe('- New thing.');
    expect(changelogEntry(CHANGELOG, '0.1.0')).toBe('- First release.');
    expect(() => changelogEntry(CHANGELOG, '0.1')).toThrow(/no entry for 0.1/);
  });

  it('cuts the text between the markers and demotes headings', () => {
    expect(between(readme('a\n### b'), INSTALL_START, INSTALL_END, 'r')).toBe('a\n### b');
    expect(() => between('none', INSTALL_START, INSTALL_END, 'README.md')).toThrow(/README.md/);
    expect(demote('### Gatekeeper\ntext #1', 1)).toBe('#### Gatekeeper\ntext #1');
  });

  it('puts changelog, both install sections and the checksum together', () => {
    const notes = releaseNotes({
      version: '0.2.0',
      zip: 'vTerminal-0.2.0-mac-arm64.zip',
      sha256: 'ab'.repeat(32),
      changelog: CHANGELOG,
      readme: readme('### Download\n\nDownload the zip.'),
      readmeCs: readme('Stáhněte zip.'),
    });
    expect(notes).toContain('- New thing.');
    expect(notes).not.toContain('First release');
    expect(notes).toContain('## Installing\n\nDownload the zip.');
    expect(notes).toContain('Stáhněte zip.');
    expect(notes).toContain(`${'ab'.repeat(32)}  vTerminal-0.2.0-mac-arm64.zip`);
  });

  it('works on the real CHANGELOG and READMEs for the current version', () => {
    const version = (
      JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version: string }
    ).version;
    const notes = releaseNotes({
      version,
      zip: `vTerminal-${version}-mac-arm64.zip`,
      sha256: '0'.repeat(64),
      changelog: readFileSync(resolve('CHANGELOG.md'), 'utf8'),
      readme: readFileSync(resolve('README.md'), 'utf8'),
      readmeCs: readFileSync(resolve('README.cs.md'), 'utf8'),
    });
    expect(notes).toContain('xattr -dr com.apple.quarantine /Applications/vTerminal.app');
    expect(notes).toContain('Privacy & Security');
  });
});
