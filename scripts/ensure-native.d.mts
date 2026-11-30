// Types of ensure-native.mjs (plain Node script, imported by its unit test).
export interface NativeLayout {
  /** native/vtnative: the sources (*.c, *.m, *.h, binding.gyp). */
  readonly sourceDir: string;
  /** The built addon. */
  readonly binary: string;
  /** SHA-256 of the sources the binary was built from. */
  readonly stamp: string;
}

export const defaultLayout: NativeLayout;

export function sourceHash(sourceDir: string): string;

export function staleReason(layout: NativeLayout, hash?: string): string | null;

export function nodeGypBuild(sourceDir: string): boolean;

export function ensureNative(options?: {
  readonly layout?: NativeLayout;
  readonly force?: boolean;
  readonly build?: (sourceDir: string) => boolean;
  readonly log?: (line: string) => void;
}): boolean;
