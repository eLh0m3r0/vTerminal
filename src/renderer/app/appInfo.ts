import { create } from 'zustand';
import type { AppInfo } from '@shared/ipc/services/app';

/** Static facts about the running app, loaded once at startup. */
export const useAppInfoStore = create<AppInfo>(() => ({
  version: '',
  isPackaged: false,
  home: '',
  userHome: '',
  systemLanguages: [],
  fullscreen: false,
  darkAppearance: false,
}));

export const useAppInfo = (): AppInfo => useAppInfoStore();

/** The user's home directory (for "~" display and path links). */
export const userHome = (): string => useAppInfoStore.getState().userHome;
