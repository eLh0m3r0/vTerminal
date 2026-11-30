/**
 * Main-process side of Settings › Appearance and › Privacy: window translucency and opacity,
 * the installed monospaced fonts, theme file import/export dialogs and live process memory.
 */
import { execFile } from 'node:child_process';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { app, dialog, type BrowserWindow } from 'electron';
import type { Translator } from '@shared/i18n';
import type { ServiceImpl } from '@shared/ipc/define';
import type { Services } from '@shared/ipc/contract';
import type { ProcessMemory } from '@shared/ipc/services/appearance';
import type { Settings } from '@shared/settings';
import { availableThemes } from '@shared/settings/theme';
import {
  MAX_THEME_FILE_BYTES,
  ThemeImportError,
  importTheme,
  slug,
} from '@shared/themes/importers';
import type { Logger } from '../../log';

export interface AppearanceRuntimeOptions {
  readonly settings: () => Settings;
  readonly translator: () => Translator;
  readonly window: () => BrowserWindow | null;
  readonly daemonMemory: () => Promise<{ pid: number; rss: number } | null>;
  /**
   * Physical footprint of a process in bytes (vtnative), as Activity Monitor's Memory column
   * counts it; null when unavailable (the panel then falls back to resident memory).
   */
  readonly footprint?: (pid: number) => number | null;
  /** Opaque window background for the settings (used when translucency is turned off). */
  readonly background: (values: Settings) => string;
  readonly logger: Logger;
}

/**
 * Asks the macOS font manager (via JavaScript for Automation, no network, ~0.3 s) for the font
 * families whose first face is fixed-pitch.
 */
const FONT_SCRIPT = `
ObjC.import('AppKit');
const fm = $.NSFontManager.sharedFontManager;
const out = [];
for (const family of ObjC.deepUnwrap(fm.availableFontFamilies)) {
  const members = ObjC.deepUnwrap(fm.availableMembersOfFontFamily(family));
  if (!members || members.length === 0) continue;
  const font = $.NSFont.fontWithNameSize(members[0][0], 12);
  if (font && font.isFixedPitch) out.push(family);
}
JSON.stringify(out);
`;

function listMonospaceFonts(): Promise<string[]> {
  return new Promise((resolve, reject) => {
    execFile(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', FONT_SCRIPT],
      { timeout: 10_000, encoding: 'utf8' },
      (error, stdout) => {
        if (error) {
          reject(new Error(error.message));
          return;
        }
        try {
          const parsed: unknown = JSON.parse(stdout.trim() || '[]');
          const names = Array.isArray(parsed)
            ? parsed.filter(
                (name): name is string => typeof name === 'string' && !name.startsWith('.'),
              )
            : [];
          resolve([...new Set(names)].sort((a, b) => a.localeCompare(b)));
        } catch (parseError) {
          reject(parseError instanceof Error ? parseError : new Error(String(parseError)));
        }
      },
    );
  });
}

const PROCESS_KINDS: Readonly<Record<string, string>> = {
  Browser: 'app',
  Tab: 'renderer',
  GPU: 'gpu',
  Utility: 'utility',
};

export function createAppearanceRuntime(options: AppearanceRuntimeOptions) {
  let fonts: Promise<string[]> | null = null;

  /** Applies translucency and opacity; at creation (`previous` absent) only non-defaults. */
  const applyWindow = (window: BrowserWindow, values: Settings, previous?: Settings): void => {
    const vibrancy = values['appearance.vibrancy'];
    if (vibrancy || (previous && previous['appearance.vibrancy'] !== vibrancy)) {
      window.setVibrancy(vibrancy ? 'under-window' : null);
      window.setBackgroundColor(vibrancy ? '#00000000' : options.background(values));
    }
    const opacity = values['appearance.windowOpacity'];
    if (opacity !== 1 || (previous && previous['appearance.windowOpacity'] !== opacity))
      window.setOpacity(opacity);
  };

  const ipc: ServiceImpl<Services['appearance']> = {
    monospaceFonts: () => {
      fonts ??= listMonospaceFonts().catch((error: unknown) => {
        options.logger.warn('listing monospaced fonts failed', error);
        fonts = null;
        return [];
      });
      return fonts;
    },
    importTheme: async () => {
      const window = options.window();
      const t = options.translator().t;
      const dialogOptions: Electron.OpenDialogOptions = {
        title: t('settings.themes.importDialogTitle'),
        buttonLabel: t('settings.themes.importButton'),
        properties: ['openFile'],
      };
      const result = window
        ? await dialog.showOpenDialog(window, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
      const file = result.filePaths[0];
      if (result.canceled || !file) return { kind: 'cancelled' };
      try {
        if ((await stat(file)).size > MAX_THEME_FILE_BYTES)
          throw new ThemeImportError('invalid', t('settings.themes.importTooLarge'));
        const text = await readFile(file, 'utf8');
        const themes = availableThemes(options.settings());
        const theme = importTheme(
          basename(file),
          text,
          themes.map((existing) => existing.id),
          themes.map((existing) => existing.name),
        );
        return { kind: 'imported', theme };
      } catch (error) {
        options.logger.warn('theme import failed', { file, error: String(error) });
        return {
          kind: 'failed',
          file: basename(file),
          message: error instanceof Error ? error.message : String(error),
        };
      }
    },
    exportTheme: async (json, name) => {
      const window = options.window();
      const t = options.translator().t;
      const dialogOptions: Electron.SaveDialogOptions = {
        title: t('settings.themes.exportDialogTitle'),
        buttonLabel: t('settings.themes.exportButton'),
        defaultPath: `${slug(name)}.json`,
      };
      const result = window
        ? await dialog.showSaveDialog(window, dialogOptions)
        : await dialog.showSaveDialog(dialogOptions);
      if (result.canceled || !result.filePath) return false;
      await writeFile(result.filePath, json, { encoding: 'utf8', mode: 0o644 });
      return true;
    },
    processMemory: async () => {
      // Physical footprint (private memory, what Activity Monitor shows), not working sets:
      // those count the shared system libraries once per process and add up to twice as much.
      const footprint = (pid: number): number | null => {
        try {
          return options.footprint?.(pid) ?? null;
        } catch {
          return null;
        }
      };
      const list: ProcessMemory[] = app.getAppMetrics().map((metric) => ({
        kind: PROCESS_KINDS[metric.type] ?? 'other',
        pid: metric.pid,
        // workingSetSize is reported in kilobytes.
        bytes: footprint(metric.pid) ?? metric.memory.workingSetSize * 1024,
      }));
      const daemon = await options.daemonMemory().catch(() => null);
      if (daemon)
        list.push({ kind: 'daemon', pid: daemon.pid, bytes: footprint(daemon.pid) ?? daemon.rss });
      return list;
    },
  };

  return {
    ipc,
    applyWindow,
    settingsChanged(window: BrowserWindow | null, previous: Settings, next: Settings): void {
      if (!window || window.isDestroyed()) return;
      if (
        previous['appearance.vibrancy'] !== next['appearance.vibrancy'] ||
        previous['appearance.windowOpacity'] !== next['appearance.windowOpacity']
      )
        applyWindow(window, next, previous);
    },
  };
}

export type AppearanceRuntime = ReturnType<typeof createAppearanceRuntime>;
