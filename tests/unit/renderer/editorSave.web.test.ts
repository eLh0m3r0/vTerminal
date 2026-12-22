/**
 * Saving a document (features/editor/model/documents.ts) against a stubbed preload bridge: the
 * disk is compared with what the buffer was based on before every save, whatever the host says
 * about change events — one can be late or missing, and the other version must not be lost.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTranslator } from '@shared/i18n';
import type { IpcResult } from '@shared/ipc/define';
import type { ReadResult } from '@shared/ipc/services/documents';
import type * as Documents from '../../../src/renderer/features/editor/model/documents';
import type * as EditorStore from '../../../src/renderer/features/editor/store';

const ok = <T>(value: T): Promise<IpcResult<T>> => Promise.resolve({ ok: true, value });

/** The file's text, null = no file, 'BINARY' = not text. */
let disk: string | null = '';
let answer: 'overwrite' | 'compare' | 'cancel' = 'cancel';
const calls = { asked: 0, written: [] as string[] };
const stamp = { mtimeMs: 1, size: 1 };
const format = { encoding: 'utf8', eol: '\n' } as unknown as Documents.TextDocument['format'];

vi.stubGlobal('window', {
  setTimeout,
  clearTimeout,
  addEventListener: () => undefined,
  vterm: {
    explorer: {},
    documents: {
      read: () =>
        ok<ReadResult>(
          disk === null
            ? { kind: 'missing', hostId: 'local' }
            : disk === 'BINARY'
              ? { kind: 'binary', hostId: 'local', ...stamp }
              : { kind: 'text', hostId: 'local', text: disk, lossy: false, ...format, ...stamp },
        ),
      write: (_workspaceId: string, _path: string, text: string) => {
        calls.written.push(text);
        disk = text;
        return ok(stamp);
      },
      askOverwrite: () => {
        calls.asked += 1;
        return ok(answer);
      },
      on: () => () => undefined,
      saveBackup: () => undefined,
      deleteBackup: () => undefined,
    },
  },
  vtermFiles: {},
});

let documents: typeof Documents;
let store: typeof EditorStore;

beforeAll(async () => {
  documents = await import('../../../src/renderer/features/editor/model/documents');
  store = await import('../../../src/renderer/features/editor/store');
  const { useSettings } = await import('../../../src/renderer/store/settings');
  useSettings.setState({ translator: createTranslator('en') });
});

beforeEach(() => {
  calls.asked = 0;
  calls.written.length = 0;
  answer = 'cancel';
});

/** A document based on `base` whose buffer holds `text`, on a host with or without events. */
function edited(base: string, text: string, watch: boolean): Documents.TextDocument {
  store.useDocuments.setState({
    hosts: {
      ws: { hostId: 'local', openWithDefaultApp: true, revealInFinder: true, watch },
    },
  });
  return new documents.TextDocument('key', 'ws', '/w/a.txt', 'local', {
    text,
    base,
    format,
    stamp,
  });
}

const noCompare = (): void => undefined;

describe('saving', () => {
  for (const watch of [true, false]) {
    it(`asks when the file changed without an event (host ${watch ? 'with' : 'without'} events)`, async () => {
      const document = edited('base', 'mine', watch);
      disk = 'written by an agent';
      expect(await document.save(noCompare)).toBe(false);
      expect(calls).toEqual({ asked: 1, written: [] });
      expect(disk).toBe('written by an agent');
      answer = 'overwrite';
      expect(await document.save(noCompare)).toBe(true);
      expect(calls.written).toEqual(['mine']);
    });
  }

  it('does not ask when the disk is as it was, holds the same text, or the file is gone', async () => {
    for (const now of ['base', 'mine', null]) {
      disk = now;
      expect(await edited('base', 'mine', true).save(noCompare)).toBe(true);
      expect(disk).toBe('mine');
    }
    expect(calls.asked).toBe(0);
  });

  it('asks when something that is not text took the place of the file', async () => {
    disk = 'BINARY';
    expect(await edited('base', 'mine', true).save(noCompare)).toBe(false);
    expect(calls).toEqual({ asked: 1, written: [] });
  });
});
