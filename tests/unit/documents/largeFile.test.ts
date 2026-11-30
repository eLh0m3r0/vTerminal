/**
 * Review 5, Q6: where the time goes when a 5 MB file opens — the parts that are ours, outside
 * Electron: decoding the bytes, building CodeMirror's document and state, parsing the visible
 * part. Budgets are generous (CI machines are slower); the figures are logged for the record.
 */
import { javascript } from '@codemirror/lang-javascript';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorState, Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { decodeContent } from '@shared/documents/encoding';

function fiveMegabytes(): Uint8Array {
  const line = 'export const value_0000000 = { name: "an example", count: 42, ok: true };\n';
  const lines: string[] = [];
  for (let i = 0; lines.length * line.length < 5 * 1024 * 1024; i += 1)
    lines.push(line.replace('0000000', String(i).padStart(7, '0')));
  return new TextEncoder().encode(lines.join(''));
}

const timed = <T>(run: () => T): [T, number] => {
  const started = performance.now();
  const value = run();
  return [value, performance.now() - started];
};

describe('opening a 5 MB file', () => {
  it('decodes, builds the editor state and parses the first screen quickly', () => {
    const bytes = fiveMegabytes();
    const [decoded, decode] = timed(() => decodeContent(bytes));
    if (decoded.kind !== 'text') throw new Error('not text');
    const [text, split] = timed(() => Text.of(decoded.text.split('\n')));
    const [state, create] = timed(() =>
      EditorState.create({ doc: text, extensions: [javascript({ typescript: true })] }),
    );
    // The first screen (≈ 60 lines), as the view asks for it; the rest parses in the background.
    const [tree, parse] = timed(() => ensureSyntaxTree(state, state.doc.line(60).to, 1_000));
    console.log(
      `large file: decode ${decode.toFixed(0)} ms, lines ${split.toFixed(0)} ms, ` +
        `state ${create.toFixed(0)} ms, first screen parsed ${parse.toFixed(0)} ms`,
    );
    expect(tree).not.toBeNull();
    expect(state.doc.lines).toBeGreaterThan(70_000);
    expect(decode + split + create + parse).toBeLessThan(1_000);
  });
});
