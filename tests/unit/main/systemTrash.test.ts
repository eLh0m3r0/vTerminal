import { describe, expect, it, vi } from 'vitest';
import { nativeFileMetadata, systemTrash } from '../../../src/main/systemTrash';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

describe('systemTrash', () => {
  it('uses the native trash (loaded once) and returns where the item went', async () => {
    const load = vi.fn(() => (path: string) => Promise.resolve(`/Trash/${path.slice(1)}`));
    const fallback = vi.fn(() => Promise.resolve());
    const trash = systemTrash(load, fallback, logger);
    expect(await trash('/a')).toBe('/Trash/a');
    expect(await trash('/b')).toBe('/Trash/b');
    expect(load).toHaveBeenCalledTimes(1);
    expect(fallback).not.toHaveBeenCalled();
  });

  it('falls back to shell.trashItem when the addon cannot be loaded (no Undo)', async () => {
    const fallback = vi.fn(() => Promise.resolve());
    const trash = systemTrash(
      () => {
        throw new Error('old addon');
      },
      fallback,
      logger,
    );
    expect(await trash('/a')).toBeNull();
    expect(fallback).toHaveBeenCalledWith('/a');
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});

describe('nativeFileMetadata', () => {
  it('loads vtnative once; without it there is none and files are saved in place', () => {
    const metadata = {
      copyXattrs: () => Promise.resolve(true),
      fileFlags: () => 0,
      setFileFlags: () => undefined,
    };
    const load = vi.fn(() => metadata);
    const native = nativeFileMetadata(load, logger);
    expect(native()).toBe(metadata);
    expect(native()).toBe(metadata);
    expect(load).toHaveBeenCalledTimes(1);
    const warn = vi.fn();
    const missing = nativeFileMetadata(
      () => {
        throw new Error('old addon');
      },
      { ...logger, warn },
    );
    expect(missing()).toBeNull();
    expect(missing()).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
