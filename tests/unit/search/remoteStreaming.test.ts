/**
 * Review round 2, M10: remote search streams like the local one. rg output from the remote host
 * is parsed as it arrives (results reach the renderer while the remote process still runs), the
 * local match cap stops the remote process, and nothing is buffered whole in main.
 */
import { describe, expect, it } from 'vitest';
import { HostError, type ExecOptions, type ExecResult, type Host } from '@shared/host/types';
import type { SearchFileResult, SearchQuery, SearchSummary } from '@shared/ipc/services/search';
import { RootWatchers } from '../../../src/main/services/fs/rootWatchers';
import { MAX_SEARCH_MATCHES, SearchService } from '../../../src/main/services/search/searchService';

const encoder = new TextEncoder();
const query: SearchQuery = {
  text: 'needle',
  caseSensitive: false,
  wholeWord: false,
  regex: false,
  include: '',
  exclude: '',
  useIgnoreFiles: true,
};

/** rg --json output for `files` files with `perFile` matches each. */
function rgOutput(files: number, perFile: number): string[] {
  const records: string[] = [];
  for (let file = 0; file < files; file += 1) {
    const path = `./f${file}.txt`;
    const lines = [JSON.stringify({ type: 'begin', data: { path: { text: path } } })];
    for (let line = 1; line <= perFile; line += 1)
      lines.push(
        JSON.stringify({
          type: 'match',
          data: {
            path: { text: path },
            lines: { text: 'a needle here\n' },
            line_number: line,
            absolute_offset: 0,
            submatches: [{ match: { text: 'needle' }, start: 2, end: 8 }],
          },
        }),
      );
    lines.push(JSON.stringify({ type: 'end', data: { path: { text: path } } }));
    records.push(`${lines.join('\n')}\n`);
  }
  return records;
}

/**
 * A remote host whose `rg` writes `records` slowly (one per tick); without streaming it can only
 * hand everything over at the end, like a buffering exec.
 */
function slowRemote(records: readonly string[]): {
  host: Host;
  state: { running: boolean; aborted: boolean; written: number };
} {
  const state = { running: false, aborted: false, written: 0 };
  const exec = async (
    file: string,
    _args: readonly string[],
    options: ExecOptions = {},
  ): Promise<ExecResult> => {
    if (file !== 'rg') throw new HostError('not-found', `${file} missing`, file);
    state.running = true;
    const collected: Uint8Array[] = [];
    try {
      for (const record of records) {
        if (options.signal?.aborted) {
          state.aborted = true;
          throw new HostError('aborted', 'aborted');
        }
        await new Promise((resolve) => setTimeout(resolve, 1));
        const chunk = encoder.encode(record);
        state.written += chunk.byteLength;
        if (options.onStdout) options.onStdout(chunk);
        else collected.push(chunk);
      }
    } finally {
      state.running = false;
    }
    const stdout = new Uint8Array(collected.reduce((sum, chunk) => sum + chunk.byteLength, 0));
    let offset = 0;
    for (const chunk of collected) {
      stdout.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { exitCode: 0, signal: null, stdout, stderr: new Uint8Array() };
  };
  const host = { id: 'ssh:test', kind: 'ssh', exec } as unknown as Host;
  return { host, state };
}

function service(): {
  search: SearchService;
  results: SearchFileResult[];
  arrivedWhileRunning: boolean[];
  done: Promise<SearchSummary>;
  state: { current: { running: boolean } | null };
} {
  const results: SearchFileResult[] = [];
  const arrivedWhileRunning: boolean[] = [];
  const state: { current: { running: boolean } | null } = { current: null };
  let resolveDone: (summary: SearchSummary) => void = () => undefined;
  const done = new Promise<SearchSummary>((resolve) => {
    resolveDone = resolve;
  });
  const search = new SearchService({
    rgPath: '/nonexistent/rg',
    localHost: {} as Host,
    env: () => ({}),
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    watchers: new RootWatchers(),
    sink: {
      results: (_id, files) => {
        results.push(...files);
        arrivedWhileRunning.push(state.current?.running === true);
      },
      done: (_id, summary) => {
        resolveDone(summary);
      },
      filesChanged: () => undefined,
    },
  });
  return { search, results, arrivedWhileRunning, done, state };
}

describe('remote search streams', () => {
  it('results arrive while the remote rg still runs', async () => {
    const { host, state: remote } = slowRemote(rgOutput(200, 1));
    const { search, results, arrivedWhileRunning, done, state } = service();
    state.current = remote;
    search.start('s', host, '/srv', query);
    const summary = await done;
    expect(summary).toMatchObject({ files: 200, matches: 200, truncated: false });
    expect(results).toHaveLength(200);
    expect(arrivedWhileRunning).toContain(true);
    search.dispose();
  });

  it('the local match cap stops the remote process', async () => {
    const records = rgOutput(400, 100); // 40 000 matches, four times the cap
    const total = records.reduce((sum, record) => sum + record.length, 0);
    const { host, state: remote } = slowRemote(records);
    const { search, done, state } = service();
    state.current = remote;
    search.start('s', host, '/srv', query);
    const summary = await done;
    expect(summary.truncated).toBe(true);
    expect(summary.matches).toBeGreaterThanOrEqual(MAX_SEARCH_MATCHES);
    expect(summary.matches).toBeLessThan(MAX_SEARCH_MATCHES + 200);
    expect(remote.aborted).toBe(true);
    expect(remote.written).toBeLessThan(total / 2);
    search.dispose();
  });
});
