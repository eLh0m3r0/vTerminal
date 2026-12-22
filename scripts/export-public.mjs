// Exports this private repository's HEAD as the public repository's content — reproducibly.
//
//   npm run export:public -- --check
//       build the export in a temp folder, scrub it, run the leak gate, print a summary
//   npm run export:public -- --push --message "vTerminal 0.1.1" [--tag v0.1.1]
//       the same, then clone the public repository into a temp folder, make its main branch
//       exactly the export (one new commit on top of its history), push it — never forced — and
//       optionally create and push an annotated tag (its version must equal package.json's)
//
// Only tracked files of HEAD are exported (never untracked or uncommitted ones), and the script
// refuses to run on a dirty tree, so what is published is always a commit of this repository.
// The private history is never pushed: the public commit is made in a fresh clone of the public
// repository, whose own history it extends.
//
// The three lists below are the whole policy; keep them here, in one place.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PUBLIC_REPO = 'eLh0m3r0/vTerminal';

/** Tracked paths that never leave this repository (globs: `*` within a segment, `**` across). */
export const EXCLUDE = [
  'docs/DESIGN-REFERENCE.md', // design study notes
  'docs/STATUS.md', // internal progress log
  'docs/briefs/**', // work briefs
  'docs/reviews/**', // review notes
  // Screenshot sets made while building; the published docs use the curated docs/images/ only.
  'docs/screenshots/**',
  '.claude/**',
];

/**
 * Rewrites applied to the export only. Most former rewrites are fixed at the source; what is
 * left is generic. `files` is a glob list; `apply(text, context)` returns the new text and how
 * many places it changed.
 */
export const REWRITES = [
  {
    name: 'drop Markdown lines that link to excluded files',
    files: ['**/*.md'],
    apply: (text, { path }) => dropLinksToExcluded(text, path),
  },
];

/**
 * The leak gate: none of these may appear in the export (text files and, as Latin-1, binary
 * ones). A rule has a `pattern`, or `words`: SHA-256 hashes of lower-cased words (also the parts
 * of camelCase words), so that the list does not spell what it keeps out. `allow(line, path)`
 * names the legitimate uses; any other hit fails the export. Character classes such as `[0]`
 * keep a pattern's own source line from matching itself.
 */
const OWNER_COPYRIGHT = /(Copyright \(c\)|©) 2026 V[á]clav M[u]dra/;
const PLACEHOLDER_USERS = ['me', 'meow', 'x', 'someone', 'example', 'runner', '<me>', '${'];
export const DENY = [
  {
    name: 'competitor product name',
    words: new Set([
      'def3735d7a0d2696775d6d72f379e4536c4d9e3cd6367f27a0bcb7f40d4558fb',
      '345da7b56ca5058e05dfd40731fffb05e685822e472c3cc090ab7530dd27d1ea',
    ]),
  },
  {
    name: "owner's name",
    pattern: /v[aá]clav|m[u]dra/i,
    allow: (line, path) => path === 'LICENSE' || OWNER_COPYRIGHT.test(line),
  },
  {
    name: 'GitHub handle outside the repository slug',
    pattern: /elh0m3r[0]/i,
    allow: (line) => !/elh0m3r[0]/i.test(withoutRepositorySlug(line)),
  },
  {
    name: 'home folder path',
    pattern: /\/Users\/[^\s'"`)/]*/i,
    allow: (line) => !/\/Users\//i.test(withoutPlaceholderHomes(line)),
  },
  { name: 'agent scratch path', pattern: /claude-50[1]/ },
  { name: 'agent session link', pattern: /claude\.ai\/code\/session_/ },
  { name: 'link to internal notes', pattern: /docs\/review[s]|docs\/brief[s]/ },
  { name: 'internal status log', pattern: /STATU[S]\.md/ },
  { name: 'design study', pattern: /DESIGN-REFERENC[E]/ },
  { name: 'private key', pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  // A signing secret written out instead of read from the repository secrets.
  {
    name: 'signing secret value',
    pattern:
      /VTERM_SIGNING_(P12_BASE64|P12_PASSWORD|KEYCHAIN_PASSWORD)\s*[:=]\s*['"]?[A-Za-z0-9+/]{12,}/,
  },
  { name: 'GitHub token', pattern: /\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{20,}/ },
  { name: 'Anthropic key', pattern: /\bsk-ant-[A-Za-z0-9_-]{16,}/ },
  { name: 'AWS access key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'Slack token', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
];

/**
 * Files that hold or may hold signing keys and certificates (the release certificate lives in
 * ~/.vterminal-signing and in the public repository's secrets, never in a file of the export).
 * Any exported path like these fails the gate, whatever its content.
 */
export const KEY_FILES = [
  '**/*.p12',
  '**/*.pfx',
  '**/*.pem',
  '**/*.key',
  '**/*.p8',
  '**/*.cer',
  '**/*.der',
  '**/*.keychain',
  '**/*.keychain-db',
  '**/*.mobileprovision',
  '**/*.provisionprofile',
];

/** This file has to name the paths EXCLUDE keeps out; nothing else is exempt anywhere. */
export const GATE_EXEMPT = {
  'scripts/export-public.mjs': ['link to internal notes', 'internal status log', 'design study'],
};

// ---------------------------------------------------------------------------------------------
// Pure helpers (unit-tested in tests/unit/scripts/exportPublic.test.ts)

/** A glob of EXCLUDE / REWRITES as a regular expression over repository paths. */
export function globToRegExp(glob) {
  let source = '';
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i];
    if (char === '*' && glob[i + 1] === '*') {
      // `**/` matches zero or more folders; a trailing `**` everything below.
      if (glob[i + 2] === '/') {
        source += '(?:.*/)?';
        i += 2;
      } else {
        source += '.*';
        i += 1;
      }
    } else if (char === '*') source += '[^/]*';
    else if (char === '?') source += '[^/]';
    else source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`);
}

export function matchesAny(path, globs) {
  return globs.some((glob) => globToRegExp(glob).test(path));
}

export function isExcluded(path, exclude = EXCLUDE) {
  return matchesAny(path, exclude);
}

/** Markdown link targets on a line (inline links and images), without titles and anchors. */
export function linkTargets(line) {
  const targets = [];
  for (const match of line.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
    const target = match[1];
    if (target !== undefined) targets.push(target);
  }
  return targets;
}

/** A relative link target resolved against the linking file, or null for URLs and anchors. */
export function resolveLink(fromPath, target) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#') || target.startsWith('/'))
    return null;
  const clean = decodeURIComponent(target.split('#')[0] ?? '');
  if (clean === '') return null;
  return posix.normalize(posix.join(posix.dirname(fromPath), clean)).replace(/\/$/, '');
}

export function dropLinksToExcluded(text, path, exclude = EXCLUDE) {
  let count = 0;
  const lines = text.split('\n').filter((line) => {
    const hit = linkTargets(line).some((target) => {
      const resolved = resolveLink(path, target);
      return resolved !== null && isExcluded(resolved, exclude);
    });
    if (hit) count++;
    return !hit;
  });
  return { text: lines.join('\n'), count };
}

/** The line without the public repository's `owner/name` slug (in URLs, badges, `gh -R …`). */
export function withoutRepositorySlug(line) {
  const slug = PUBLIC_REPO.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return line.replace(new RegExp(`(?<![\\w.-])${slug}(?![\\w-])`, 'gi'), '');
}

export function withoutPlaceholderHomes(line) {
  let out = line;
  for (const name of PLACEHOLDER_USERS) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // The placeholder must end there: `me` and `me/…` count, `mel` does not.
    const tail = /\w$/.test(name) ? '(?![\\w.-])' : '';
    out = out.replace(new RegExp(`/Users/${escaped}${tail}`, 'gi'), '');
  }
  return out;
}

const hashes = new Map();
export function sha256(text) {
  let hash = hashes.get(text);
  if (hash === undefined) {
    hash = createHash('sha256').update(text).digest('hex');
    if (hashes.size < 200_000) hashes.set(text, hash);
  }
  return hash;
}

/** Lower-cased words of a line, plus the parts of camelCase words. */
export function wordsOf(line) {
  const words = new Set();
  for (const match of line.matchAll(/[\p{L}\p{N}]+/gu)) {
    const word = match[0];
    words.add(word.toLowerCase());
    for (const part of word.split(/(?<=[\p{Ll}\p{N}])(?=\p{Lu})/u)) words.add(part.toLowerCase());
  }
  return words;
}

function lineHits(rule, line) {
  if (rule.pattern !== undefined) return rule.pattern.test(line);
  for (const word of wordsOf(line)) if (rule.words.has(sha256(word))) return true;
  return false;
}

/** Every deny-list hit in one file's text: `{ path, line, rule, text }`. */
export function scanText(path, text, deny = DENY, exempt = GATE_EXEMPT) {
  const hits = [];
  const skip = new Set(exempt[path] ?? []);
  const rules = deny.filter((rule) => !skip.has(rule.name));
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    for (const rule of rules) {
      if (!lineHits(rule, line)) continue;
      if (rule.allow?.(line, path) === true) continue;
      // Word rules print no excerpt: the report must not spell the word either.
      const excerpt = rule.words === undefined ? line.trim().slice(0, 160) : '';
      hits.push({ path, line: index + 1, rule: rule.name, text: excerpt });
    }
  });
  return hits;
}

export function isBinary(buffer) {
  return buffer.subarray(0, 8192).includes(0);
}

/** Applies REWRITES to one file; returns the new text and per-rule counts. */
export function rewriteFile(path, text, rewrites = REWRITES) {
  let current = text;
  const counts = {};
  for (const rule of rewrites) {
    if (!matchesAny(path, rule.files)) continue;
    const result = rule.apply(current, { path });
    current = result.text;
    if (result.count > 0) counts[rule.name] = result.count;
  }
  return { text: current, counts };
}

/** Relative Markdown links whose target is not part of the export. */
export function brokenLinks(path, text, exists) {
  const broken = [];
  text.split('\n').forEach((line, index) => {
    for (const target of linkTargets(line)) {
      const resolved = resolveLink(path, target);
      if (resolved !== null && !exists(resolved))
        broken.push({ path, line: index + 1, rule: 'broken relative link', text: target });
    }
  });
  return broken;
}

/**
 * The gate over a whole export: key material files, deny-list hits in every file plus broken
 * Markdown links.
 */
export function gate(files, deny = DENY, exempt = GATE_EXEMPT) {
  const paths = new Set(files.map((file) => file.path));
  const folders = new Set();
  for (const path of paths) {
    let folder = posix.dirname(path);
    while (folder !== '.' && !folders.has(folder)) {
      folders.add(folder);
      folder = posix.dirname(folder);
    }
  }
  const exists = (path) => paths.has(path) || folders.has(path) || path === '.';
  const hits = [];
  for (const file of files) {
    if (matchesAny(file.path, KEY_FILES))
      hits.push({ path: file.path, line: 0, rule: 'key material file', text: '' });
    hits.push(...scanText(file.path, file.text, deny, exempt));
    if (!file.binary && file.path.endsWith('.md'))
      hits.push(...brokenLinks(file.path, file.text, exists));
  }
  return hits;
}

// ---------------------------------------------------------------------------------------------
// The export

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function git(args, options = {}) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', ...options });
}

function parseArgs(argv) {
  const options = { check: false, push: false, message: null, tag: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--check') options.check = true;
    else if (arg === '--push') options.push = true;
    else if (arg === '--message') options.message = argv[++i] ?? null;
    else if (arg === '--tag') options.tag = argv[++i] ?? null;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!options.check && !options.push) throw new Error('choose --check or --push');
  if (options.push && (options.message === null || options.message.trim() === ''))
    throw new Error('--push needs --message "<commit message>"');
  if (options.tag !== null && !options.push) throw new Error('--tag needs --push');
  if (options.tag !== null && !/^v\d+\.\d+\.\d+$/.test(options.tag))
    throw new Error(`--tag must look like v1.2.3, got ${options.tag}`);
  return options;
}

/** Writes the export of HEAD into `target`; returns its files (text decoded, binary flagged). */
function buildExport(target) {
  const tracked = git(['ls-tree', '-r', '-z', '--name-only', 'HEAD'])
    .split('\0')
    .filter((path) => path !== '');
  const included = tracked.filter((path) => !isExcluded(path));
  // `git archive` with an explicit, literal path list: only committed content, file modes kept.
  const archive = execFileSync(
    'git',
    ['--literal-pathspecs', 'archive', '--format=tar', 'HEAD', '--', ...included],
    { cwd: root, maxBuffer: 1024 * 1024 * 1024 },
  );
  execFileSync('tar', ['-x', '-f', '-', '-C', target], { input: archive });
  const counts = {};
  const files = included.map((path) => {
    const full = join(target, path);
    const data = readFileSync(full);
    if (isBinary(data))
      return { path, binary: true, text: data.toString('latin1'), size: data.length };
    const result = rewriteFile(path, data.toString('utf8'));
    for (const [rule, count] of Object.entries(result.counts))
      counts[rule] = (counts[rule] ?? 0) + count;
    if (result.text !== data.toString('utf8')) writeFileSync(full, result.text);
    return { path, binary: false, text: result.text, size: Buffer.byteLength(result.text) };
  });
  return { files, excluded: tracked.length - included.length, rewrites: counts };
}

function report(hits) {
  for (const hit of hits) console.error(`  ${hit.path}:${hit.line}  [${hit.rule}]  ${hit.text}`);
}

function formatSize(bytes) {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${(bytes / 1024).toFixed(0)} KB`;
}

function publicCommit(exportDir, files, options, version) {
  const work = mkdtempSync(join(tmpdir(), 'vterm-public-'));
  const clone = join(work, 'repo');
  execFileSync('gh', ['repo', 'clone', PUBLIC_REPO, clone, '--', '--quiet', '--no-checkout'], {
    stdio: 'inherit',
  });
  const inClone = (args, extra = {}) =>
    execFileSync('git', ['-C', clone, ...args], { encoding: 'utf8', ...extra });
  // Pushes authenticate through the GitHub CLI; this applies to the temp clone only.
  inClone(['config', 'credential.helper', '!gh auth git-credential']);
  const branch = inClone(['symbolic-ref', '--short', 'HEAD']).trim();
  if (branch !== 'main') throw new Error(`public repository's default branch is ${branch}`);
  // The clone's index becomes exactly the export: git reads the export folder as work tree.
  const withTree = ['--git-dir', join(clone, '.git'), '--work-tree', exportDir];
  execFileSync('git', [...withTree, 'read-tree', 'HEAD']);
  execFileSync('git', [...withTree, 'add', '--all', '--force', '.']);
  const staged = execFileSync('git', [...withTree, 'diff', '--cached', '--stat'], {
    encoding: 'utf8',
  });
  if (staged.trim() === '') {
    console.log('public repository already matches the export; no commit made');
  } else {
    console.log(staged.trimEnd().split('\n').slice(-1)[0]);
    execFileSync('git', [...withTree, 'commit', '--quiet', '--file', '-'], {
      input: `${options.message.trim()}\n`,
    });
  }
  const tree = inClone(['ls-tree', '-r', '--name-only', 'HEAD']).split('\n').filter(Boolean);
  if (tree.length !== files.length)
    throw new Error(`public tree has ${tree.length} files, the export ${files.length}`);
  if (staged.trim() !== '') inClone(['push', 'origin', 'main'], { stdio: 'inherit' });
  if (options.tag !== null) {
    if (options.tag !== `v${version}`)
      throw new Error(`--tag ${options.tag} does not match package.json version ${version}`);
    const remote = inClone(['ls-remote', '--tags', 'origin', `refs/tags/${options.tag}`]);
    if (remote.trim() !== '')
      throw new Error(`tag ${options.tag} already exists in ${PUBLIC_REPO}`);
    inClone(['tag', '--annotate', options.tag, '--message', `vTerminal ${version}`]);
    inClone(['push', 'origin', `refs/tags/${options.tag}`], { stdio: 'inherit' });
  }
  const head = inClone(['rev-parse', 'HEAD']).trim();
  console.log(`public main: ${head}${options.tag === null ? '' : ` (tag ${options.tag})`}`);
  console.log(`temp clone: ${clone}`);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const dirty = git(['status', '--porcelain']).trim();
  if (dirty !== '') {
    console.error('export-public: the working tree is not clean; commit first:\n' + dirty);
    process.exit(1);
  }
  const head = git(['rev-parse', '--short', 'HEAD']).trim();
  const work = mkdtempSync(join(tmpdir(), 'vterm-export-'));
  const exportDir = join(work, 'vTerminal');
  mkdirSync(exportDir);
  const { files, excluded, rewrites } = buildExport(exportDir);

  const hits = gate(files);
  for (const extra of [options.message, options.tag]) {
    if (extra !== null) hits.push(...scanText('(commit message or tag)', extra));
  }
  const total = files.reduce((sum, file) => sum + file.size, 0);
  const version = JSON.parse(readFileSync(join(exportDir, 'package.json'), 'utf8')).version;
  console.log(`export of ${head} (version ${version}): ${exportDir}`);
  console.log(`  ${files.length} files, ${formatSize(total)}; ${excluded} tracked files excluded`);
  for (const [rule, count] of Object.entries(rewrites))
    console.log(`  rewrite: ${rule} × ${count}`);
  const images = files.filter((file) => file.binary && file.path.startsWith('docs/'));
  console.log(
    `  docs images: ${images.length}, ${formatSize(images.reduce((sum, f) => sum + f.size, 0))}`,
  );
  for (const file of [...files].sort((a, b) => b.size - a.size).slice(0, 5))
    console.log(`  largest: ${file.path} ${formatSize(file.size)}`);
  if (hits.length > 0) {
    console.error(`export-public: leak gate failed, ${hits.length} hit(s):`);
    report(hits);
    process.exit(1);
  }
  console.log('  leak gate: clean');
  // Sanity: the folder on disk is what was scanned.
  const onDisk = countFiles(exportDir);
  if (onDisk !== files.length)
    throw new Error(`export has ${onDisk} files, scanned ${files.length}`);
  if (options.push) publicCommit(exportDir, files, options, version);
}

function countFiles(folder) {
  let count = 0;
  for (const entry of readdirSync(folder)) {
    const full = join(folder, entry);
    count += statSync(full).isDirectory() ? countFiles(full) : 1;
  }
  return count;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(`export-public: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
