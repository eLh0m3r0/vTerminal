/**
 * Coalesces frequent saves into one write after `delayMs` of quiet. `flushSync` writes pending
 * data immediately (quit path). Each write is atomic (see atomicFile.ts).
 */
export interface DebouncedWriterOptions {
  readonly delayMs: number;
  readonly write: () => Promise<void>;
  readonly writeSync: () => void;
  readonly onError: (error: unknown) => void;
}

export class DebouncedWriter {
  private timer: NodeJS.Timeout | null = null;
  private dirty = false;
  private writing: Promise<void> | null = null;

  constructor(private readonly options: DebouncedWriterOptions) {}

  schedule(): void {
    this.dirty = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.options.delayMs);
  }

  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.writing) await this.writing;
    if (!this.dirty) return;
    this.dirty = false;
    this.writing = this.options.write().catch((error: unknown) => {
      this.options.onError(error);
    });
    try {
      await this.writing;
    } finally {
      this.writing = null;
    }
  }

  /**
   * Quit path. A write still in flight counts as pending: the process may end before it lands,
   * so the data is written again now (the writer makes the synchronous write win).
   */
  flushSync(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.dirty && !this.writing) return;
    this.dirty = false;
    try {
      this.options.writeSync();
    } catch (error) {
      this.options.onError(error);
    }
  }

  /** Data not yet safely on disk: scheduled, or being written. */
  get pending(): boolean {
    return this.dirty || this.writing !== null;
  }
}
