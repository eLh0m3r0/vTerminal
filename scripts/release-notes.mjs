// The GitHub Release text for one version, printed to stdout (used by .github/workflows/release.yml):
// the CHANGELOG.md entry of that version, the "Installing" sections of README.md and README.cs.md
// (between `<!-- install:start -->` and `<!-- install:end -->`, so the release and the READMEs
// never disagree) and the archive's SHA-256. GitHub's generated notes are appended after it.
//
// Usage: node scripts/release-notes.mjs <version> <zip name> <sha256>
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const INSTALL_START = '<!-- install:start -->';
export const INSTALL_END = '<!-- install:end -->';

/** The text between two marker lines (exclusive), trimmed; throws when a marker is missing. */
export function between(text, start, end, what) {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from + start.length);
  if (from < 0 || to < 0) throw new Error(`${what}: markers ${start} … ${end} not found`);
  return text.slice(from + start.length, to).trim();
}

/** The body of `## [version]` (or `## version`) in a Keep-a-Changelog style file. */
export function changelogEntry(text, version) {
  const lines = text.split('\n');
  const heading = new RegExp(`^## \\[?${version.replace(/\./g, '\\.')}\\]?(\\s|$)`);
  const start = lines.findIndex((line) => heading.test(line));
  if (start < 0) throw new Error(`CHANGELOG.md has no entry for ${version}`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^## /.test(line));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n').trim();
}

/** Demotes Markdown headings by `levels` so sections nest under the release's own headings. */
export function demote(markdown, levels) {
  return markdown.replace(
    /^(#{1,6}) /gm,
    (_, hashes) => `${'#'.repeat(Math.min(6, hashes.length + levels))} `,
  );
}

/** An install section without its own heading (the release notes give it one). */
function installSection(readme, what) {
  return demote(between(readme, INSTALL_START, INSTALL_END, what).replace(/^#{1,6} .*\n+/, ''), 1);
}

export function releaseNotes({ version, zip, sha256, changelog, readme, readmeCs }) {
  return [
    changelogEntry(changelog, version),
    '',
    '## Installing',
    '',
    installSection(readme, 'README.md'),
    '',
    '## Instalace (česky)',
    '',
    installSection(readmeCs, 'README.cs.md'),
    '',
    '## Checksum',
    '',
    '```',
    `${sha256}  ${zip}`,
    '```',
    '',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [version, zip, sha256] = process.argv.slice(2);
  if (version === undefined || zip === undefined || sha256 === undefined) {
    console.error('usage: node scripts/release-notes.mjs <version> <zip name> <sha256>');
    process.exit(1);
  }
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const read = (name) => readFileSync(join(root, name), 'utf8');
  process.stdout.write(
    releaseNotes({
      version,
      zip,
      sha256,
      changelog: read('CHANGELOG.md'),
      readme: read('README.md'),
      readmeCs: read('README.cs.md'),
    }),
  );
}
