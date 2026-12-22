/**
 * The GitHub workflows: who gets the signing key and the right to publish. A dependency's install
 * script or a test that could read the key could sign an update for every installed copy.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const dir = join(__dirname, '../../../.github/workflows');
const read = (name: string): string =>
  readFileSync(join(dir, name), 'utf8')
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');

/** The parts of a block that start with `start` lines, by their first line. */
function parts(text: string, start: RegExp): string[] {
  const found: string[] = [];
  for (const line of text.split('\n')) {
    if (start.test(line)) found.push(line);
    else if (found.length > 0) found[found.length - 1] += `\n${line}`;
  }
  return found;
}

const release = read('release.yml');
const top = release.slice(0, release.indexOf('\njobs:'));
const jobs = parts(release.slice(release.indexOf('\njobs:') + 7), /^ {2}[a-z]+:$/).map((text) => ({
  name: text.trimStart().split(':')[0] ?? '',
  text,
  steps: parts(text, /^ {6}- /),
}));
const job = (name: string): (typeof jobs)[number] => {
  const found = jobs.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`no job ${name}`);
  return found;
};
const SECRET_VALUE = /\$\{\{ *secrets\.\w+ *\}\}/;
const RUNS_NPM_CODE = /\b(npm|npx|vitest)\b/;

describe('release workflow', () => {
  it('has the jobs this test knows', () => {
    expect(jobs.map(({ name }) => name)).toEqual(['preflight', 'test', 'package', 'publish']);
  });

  it('fails first of all when the signing secrets are missing', () => {
    const [first] = job('preflight').steps;
    expect(first).toContain('secrets.VTERM_SIGNING_P12_BASE64 !=');
    expect(first).toContain('secrets.VTERM_SIGNING_P12_PASSWORD !=');
    expect(first).toContain('exit 1');
    expect(job('test').text).toContain('needs: preflight');
    expect(job('package').text).toContain('needs: [preflight, test]');
  });

  it('gives the key to the packaging job alone, after everything was installed and built', () => {
    expect(jobs.filter(({ text }) => SECRET_VALUE.test(text)).map(({ name }) => name)).toEqual([
      'package',
    ]);
    const { steps } = job('package');
    const signing = steps.findIndex((step) => SECRET_VALUE.test(step));
    expect(steps.filter((step) => SECRET_VALUE.test(step))).toHaveLength(1);
    expect(steps.slice(0, signing).join('\n')).toMatch(/npm ci[^]*npm run build/);
    expect(steps[signing + 1]).toContain('node scripts/package.mjs');
    expect(steps[signing + 2]).toMatch(/if: always\(\)[^]*security delete-keychain/);
    expect(steps.slice(signing).filter((step) => RUNS_NPM_CODE.test(step))).toEqual([]);
    // Nothing about the keychain outlives the step that needs it.
    expect(release).not.toContain('GITHUB_ENV');
  });

  it('lets only the publishing job write, and runs no code of the repository there', () => {
    expect(top).toMatch(/^permissions:\n {2}contents: read$/m);
    expect(release.match(/\b[a-z-]+: write\b/g)).toEqual(['contents: write']);
    const { text } = job('publish');
    expect(text).toContain('contents: write');
    expect(text).not.toMatch(/checkout|\bnode\b|scripts\//);
    expect(text).not.toMatch(RUNS_NPM_CODE);
    expect(jobs.filter((j) => j.text.includes('github.token')).map((j) => j.name)).toEqual([
      'publish',
    ]);
  });
});

describe('all workflows', () => {
  for (const name of readdirSync(dir)) {
    it(`${name}: actions pinned by commit, checkouts leave no token behind`, () => {
      const uses = parts(read(name), /^ {6}- /).filter((step) => step.includes('uses:'));
      expect(uses.length).toBeGreaterThan(0);
      for (const step of uses) {
        expect(step).toMatch(/uses: [\w-]+\/[\w-]+@[0-9a-f]{40} # v\d/);
        if (step.includes('actions/checkout@'))
          expect(step).toContain('persist-credentials: false');
      }
    });
  }
});
