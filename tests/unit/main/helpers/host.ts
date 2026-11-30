import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadNative } from '../../../../src/daemon/native';
import { installFileMetadata } from '../../../../src/main/services/hosts/fileMetadata';
import { LocalHost, type LocalHostOptions } from '../../../../src/main/services/hosts/localHost';

const native = loadNative(resolve('native/vtnative/build/Release/vtnative.node'));
installFileMetadata(native);

/** A LocalHost for file-system tests (terminals are never started), with the real vtnative. */
export function testHost(trashItem?: (path: string) => Promise<string | null>): LocalHost {
  return new LocalHost({ ...hostOptions(), ...(trashItem ? { trashItem } : {}) });
}

/** The options of `testHost` (to vary one of them). */
export function hostOptions(): LocalHostOptions {
  return {
    fileMetadata: () => native,
    launcher: {
      create: () => Promise.reject(new Error('no terminals in this test')),
    },
    terminalConfig: () => ({ shell: '', shellIntegration: false }),
    integrationDir: '/nonexistent',
    loginShell: '/bin/zsh',
    baseEnv: () => ({ PATH: '/usr/bin:/bin', HOME: tmpdir() }),
    envOptions: {
      appVersion: '0.0.0',
      fallbackLocale: 'en_US.UTF-8',
      defaults: { HOME: tmpdir(), USER: 'test', SHELL: '/bin/zsh', PATH: '/usr/bin:/bin' },
    },
  };
}

export function tempDir(prefix: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}
