/**
 * Explorer E2E helpers: a fixture tree, opening the explorer, row locators, and simulated
 * drags. OS-level drags cannot be driven by Playwright, so drops are dispatched as real DOM
 * DragEvents whose DataTransfer carries real, file-backed File objects (obtained through a
 * file input, so the preload's webUtils.getPathForFile resolves them exactly like Finder drops).
 * The native drag-out itself is recorded in main instead of starting an OS drag session.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { createHome, launchWithWorkspace, type LaunchOptions, type VtApp } from './app';

export interface ExplorerApp extends VtApp {
  readonly project: string;
  /** Where "Move to Trash" puts items in tests (VTERM_TRASH_DIR). */
  readonly trash: string;
  readonly tree: Locator;
}

/** Launches with a project folder containing `files` and the explorer open. */
export async function launchExplorer(
  files: Readonly<Record<string, string | null>>,
  options: LaunchOptions & { readonly waitForPrompt?: boolean } = {},
): Promise<ExplorerApp> {
  const home = options.home ?? createHome();
  const trash = join(home, 'trash');
  writeTree(join(home, 'project'), files);
  const vt = await launchWithWorkspace({
    ...options,
    home,
    env: { VTERM_TRASH_DIR: trash, ...options.env },
  });
  const tree = await openExplorer(vt.page);
  return { ...vt, trash, tree };
}

export function writeTree(root: string, files: Readonly<Record<string, string | null>>): void {
  for (const [relative, content] of Object.entries(files)) {
    const path = join(root, relative);
    if (content === null) mkdirSync(path, { recursive: true });
    else {
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, content);
    }
  }
}

export async function openExplorer(page: Page): Promise<Locator> {
  const sidebar = page.locator('.right-sidebar');
  // The app must have booted (keyboard handlers installed) before the shortcut is pressed.
  // Generous: several apps may be starting in parallel.
  await expect(page.locator('.pane, .pane-area--empty').first()).toBeVisible({ timeout: 30_000 });
  if (!(await sidebar.isVisible())) await page.keyboard.press('Alt+Meta+B');
  await expect(sidebar).toBeVisible();
  const tree = sidebar.locator('.explorer-tree');
  await expect(tree).toBeVisible();
  return tree;
}

export function row(page: Page, path: string): Locator {
  return page.locator(`.explorer-row[data-path="${path.replaceAll('"', '\\"')}"]`);
}

/** Names of the visible rows, indented by depth (two spaces per level). */
export async function visibleRows(page: Page): Promise<string[]> {
  return page.locator('.explorer-tree .explorer-row[data-path]').evaluateAll((rows) =>
    rows
      .map((element) => ({
        top: new DOMMatrixReadOnly(getComputedStyle(element).transform).m42,
        text: `${'  '.repeat(Number(element.getAttribute('aria-level')) - 1)}${element.querySelector('.explorer-row__name')?.textContent ?? ''}`,
      }))
      .sort((a, b) => a.top - b.top)
      .map((item) => item.text),
  );
}

export async function nativeDrags(
  app: ElectronApplication,
): Promise<{ file: string; files?: string[]; iconEmpty: boolean }[]> {
  return app.evaluate(
    () =>
      ((globalThis as { __vtDrags?: unknown[] }).__vtDrags ?? []) as {
        file: string;
        files?: string[];
        iconEmpty: boolean;
      }[],
  );
}

/** Loads real files into a hidden <input type=file> so DataTransfers can carry them. */
export async function stageFiles(page: Page, paths: readonly string[]): Promise<void> {
  await page.evaluate(() => {
    let input = document.getElementById('vt-test-files') as HTMLInputElement | null;
    if (!input) {
      input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      input.id = 'vt-test-files';
      input.style.display = 'none';
      document.body.appendChild(input);
    }
  });
  await page.setInputFiles('#vt-test-files', [...paths]);
}

export interface DragOptions {
  readonly altKey?: boolean;
  readonly metaKey?: boolean;
  /** Pointer position inside the target (fractions of its box); default centre. */
  readonly at?: { readonly x: number; readonly y: number };
  /** Hover this long before dropping (auto-expand). */
  readonly hoverMs?: number;
  /** Only hover, do not drop (to inspect feedback). */
  readonly drop?: boolean;
}

/**
 * The drop effect (the cursor the OS shows) our handler sets for one dragover of the staged
 * files over `target`: 'copy', 'move', 'none' (refused) — or 'unset' when no handler set one.
 */
export async function dropEffect(
  page: Page,
  target: Locator,
  options: Pick<DragOptions, 'altKey' | 'metaKey'> = {},
): Promise<string> {
  const box = await target.boundingBox();
  if (!box) throw new Error('drop target not visible');
  return page.evaluate(
    ({ x, y, alt, meta }) => {
      const input = document.getElementById('vt-test-files') as HTMLInputElement | null;
      const transfer = new DataTransfer();
      for (const file of input?.files ?? []) transfer.items.add(file);
      // Outside a real OS drag session Chromium ignores dropEffect writes: record them instead.
      let effect = 'unset';
      Object.defineProperty(transfer, 'dropEffect', {
        configurable: true,
        get: () => effect,
        set: (value: string) => {
          effect = value;
        },
      });
      const init = {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        dataTransfer: transfer,
      };
      const under = document.elementFromPoint(x, y);
      under?.dispatchEvent(new DragEvent('dragover', { ...init, altKey: alt, metaKey: meta }));
      return transfer.dropEffect;
    },
    {
      x: box.x + box.width / 2,
      y: box.y + box.height / 2,
      alt: options.altKey ?? false,
      meta: options.metaKey ?? false,
    },
  );
}

/**
 * Sends dragenter/dragover (repeatedly, like a real drag) and drop to `target`, carrying the
 * staged files. Without `dragStartFrom` it behaves like a drag from Finder.
 */
export async function dragFiles(
  page: Page,
  target: Locator,
  options: DragOptions & { readonly dragStartFrom?: Locator } = {},
): Promise<void> {
  if (options.dragStartFrom) {
    await options.dragStartFrom.dispatchEvent('dragstart', {});
  }
  const box = await target.boundingBox();
  if (!box) throw new Error('drop target not visible');
  const x = box.x + box.width * (options.at?.x ?? 0.5);
  const y = box.y + box.height * (options.at?.y ?? 0.5);
  const handle = await target.elementHandle();
  await page.evaluate(
    async ({ element, x: clientX, y: clientY, alt, meta, hoverMs, drop }) => {
      const input = document.getElementById('vt-test-files') as HTMLInputElement | null;
      const transfer = new DataTransfer();
      for (const file of input?.files ?? []) transfer.items.add(file);
      const init = {
        bubbles: true,
        cancelable: true,
        clientX,
        clientY,
        altKey: alt,
        metaKey: meta,
        dataTransfer: transfer,
      };
      const node = element as Element;
      const under = document.elementFromPoint(clientX, clientY) ?? node;
      under.dispatchEvent(new DragEvent('dragenter', init));
      const started = performance.now();
      do {
        (document.elementFromPoint(clientX, clientY) ?? node).dispatchEvent(
          new DragEvent('dragover', init),
        );
        await new Promise((resolve) => setTimeout(resolve, 50));
      } while (performance.now() - started < hoverMs);
      if (drop) {
        (document.elementFromPoint(clientX, clientY) ?? node).dispatchEvent(
          new DragEvent('drop', init),
        );
      }
    },
    {
      element: handle,
      x,
      y,
      alt: options.altKey ?? false,
      meta: options.metaKey ?? false,
      hoverMs: options.hoverMs ?? 100,
      drop: options.drop ?? true,
    },
  );
}
