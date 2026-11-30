import { describe, expect, it } from 'vitest';
import {
  extensionOf,
  fileKind,
  imageMimeType,
  parentDirectory,
  relativeTo,
  resolvePath,
} from '@shared/documents/files';
import { detectIndentation } from '@shared/documents/indent';
import { isDirty, keepMine, observeDisk, type SyncState } from '@shared/documents/sync';
import { isInside, movedPath } from '../../../src/renderer/workbench/fileEvents';

describe('detectIndentation', () => {
  it('recognises 2- and 4-space indentation', () => {
    expect(detectIndentation('a {\n  b {\n    c\n  }\n}\n')).toEqual({ useTabs: false, size: 2 });
    expect(detectIndentation('def f():\n    if x:\n        y\n    z\n')).toEqual({
      useTabs: false,
      size: 4,
    });
  });

  it('recognises tabs', () => {
    expect(detectIndentation('a\n\tb\n\t\tc\n\td\n')).toEqual({ useTabs: true, size: 4 });
  });

  it('ignores alignment noise and block-comment continuation lines', () => {
    const source = [
      '/**',
      ' * docs',
      ' */',
      'function f() {',
      '    call(a,',
      '         b);',
      '    if (x) {',
      '        y();',
      '    }',
      '}',
    ].join('\n');
    expect(detectIndentation(source)).toEqual({ useTabs: false, size: 4 });
  });

  it('returns null without evidence', () => {
    expect(detectIndentation('')).toBeNull();
    expect(detectIndentation('one\ntwo\nthree')).toBeNull();
  });
});

describe('file helpers', () => {
  it('classifies files by extension', () => {
    expect(fileKind('/a/README.md')).toBe('markdown');
    expect(fileKind('/a/Notes.MARKDOWN')).toBe('markdown');
    expect(fileKind('/a/x.png')).toBe('image');
    expect(fileKind('/a/icon.SVG')).toBe('image');
    expect(fileKind('/a/doc.pdf')).toBe('pdf');
    expect(fileKind('/a/main.ts')).toBe('text');
    expect(fileKind('/a/.gitignore')).toBe('text');
    expect(extensionOf('/a/.env')).toBe('');
    expect(extensionOf('/a.b/c')).toBe('');
  });

  it('only serves image MIME types', () => {
    expect(imageMimeType('/x/a.jpg')).toBe('image/jpeg');
    expect(imageMimeType('/x/a.svg')).toBe('image/svg+xml');
    expect(imageMimeType('/x/a.html')).toBeNull();
    expect(imageMimeType('/x/a.js')).toBeNull();
    expect(imageMimeType('/x/constructor')).toBeNull();
  });

  it('resolves and relativises paths', () => {
    expect(parentDirectory('/a/b/c.md')).toBe('/a/b');
    expect(parentDirectory('/c.md')).toBe('/');
    expect(resolvePath('/a/b', '../img/x.png')).toBe('/a/img/x.png');
    expect(resolvePath('/a/b', './x.png')).toBe('/a/b/x.png');
    expect(resolvePath('/a/b', '/abs/x.png')).toBe('/abs/x.png');
    expect(resolvePath('/', '../../x')).toBe('/x');
    expect(relativeTo('/root/src/a.ts', '/root')).toBe('src/a.ts');
    expect(relativeTo('/other/a.ts', '/root')).toBe('/other/a.ts');
    expect(relativeTo('/rootling/a.ts', '/root')).toBe('/rootling/a.ts');
  });

  it('rewrites moved paths, including everything inside a moved folder', () => {
    expect(movedPath('/w/a.ts', '/w/a.ts', '/w/b.ts')).toBe('/w/b.ts');
    expect(movedPath('/w/src/x/y.ts', '/w/src', '/w/lib')).toBe('/w/lib/x/y.ts');
    expect(movedPath('/w/srcx/y.ts', '/w/src', '/w/lib')).toBeNull();
    expect(movedPath('/w/other.ts', '/w/a.ts', '/w/b.ts')).toBeNull();
    expect(isInside('/w/a', '/w')).toBe(true);
    expect(isInside('/w', '/w')).toBe(true);
    expect(isInside('/wx', '/w')).toBe(false);
  });
});

describe('observeDisk (external changes)', () => {
  const clean: SyncState = { base: 'one', buffer: 'one', disk: 'in-sync' };
  const dirty: SyncState = { base: 'one', buffer: 'mine', disk: 'in-sync' };

  it('reloads a clean buffer silently', () => {
    expect(observeDisk(clean, { kind: 'text', text: 'two' })).toEqual({
      disk: 'in-sync',
      reaction: { kind: 'reload', text: 'two' },
    });
  });

  it('raises a conflict for a dirty buffer', () => {
    expect(observeDisk(dirty, { kind: 'text', text: 'two' })).toEqual({
      disk: 'conflict',
      reaction: { kind: 'none' },
    });
  });

  it('ignores events that did not change the content (touch, own atomic save echo)', () => {
    expect(observeDisk(clean, { kind: 'text', text: 'one' }).reaction).toEqual({ kind: 'none' });
    expect(observeDisk(dirty, { kind: 'text', text: 'one' })).toEqual({
      disk: 'in-sync',
      reaction: { kind: 'none' },
    });
  });

  it('adopts disk content equal to the buffer (saved elsewhere with the same text)', () => {
    expect(observeDisk(dirty, { kind: 'text', text: 'mine' })).toEqual({
      disk: 'in-sync',
      reaction: { kind: 'adopt', text: 'mine' },
    });
  });

  it('tracks deletion and re-creation', () => {
    const deleted = observeDisk(clean, { kind: 'deleted' });
    expect(deleted).toEqual({ disk: 'deleted', reaction: { kind: 'none' } });
    const back = observeDisk({ ...clean, disk: deleted.disk }, { kind: 'text', text: 'one' });
    expect(back.disk).toBe('in-sync');
    const recreated = observeDisk({ ...clean, disk: 'deleted' }, { kind: 'text', text: 'new' });
    expect(recreated.reaction).toEqual({ kind: 'reload', text: 'new' });
    const dirtyRecreated = observeDisk(
      { ...dirty, disk: 'deleted' },
      { kind: 'text', text: 'new' },
    );
    expect(dirtyRecreated.disk).toBe('conflict');
  });

  it('never replaces a buffer with unreadable content', () => {
    expect(observeDisk(clean, { kind: 'unreadable' })).toEqual({
      disk: 'conflict',
      reaction: { kind: 'none' },
    });
  });

  it('a conflict that is reverted on disk resolves itself', () => {
    expect(observeDisk({ ...dirty, disk: 'conflict' }, { kind: 'text', text: 'one' }).disk).toBe(
      'in-sync',
    );
  });

  it('"keep mine" makes the disk text the new base and keeps the buffer dirty', () => {
    const next = { ...dirty, ...keepMine('two') };
    expect(next.disk).toBe('in-sync');
    expect(isDirty(next)).toBe(true);
    // A later identical event is not a conflict any more.
    expect(observeDisk(next, { kind: 'text', text: 'two' })).toEqual({
      disk: 'in-sync',
      reaction: { kind: 'none' },
    });
  });
});
