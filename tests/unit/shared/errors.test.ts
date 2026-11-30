/**
 * Review finding #37: every error code main can send has a localised reason (en + cs); the raw
 * message is never the reason.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { errorInfo, errorMessageKey, hasKnownCode } from '@shared/errors';
import { HOST_ERROR_CODES, HostError } from '@shared/host/types';
import { ERROR_CODES as DAEMON_ERROR_CODES } from '@shared/protocol/messages';
import '@shared/i18n/all';
import { createTranslator } from '@shared/i18n';
import { cs } from '@shared/i18n/locales/cs';
import { NATIVE_ADDON_ERROR_CODES } from '../../../src/daemon/native';

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sources(path) : path.endsWith('.ts') ? [path] : [];
  });
}

describe('error reasons', () => {
  it('cover every HostError, daemon and IpcError code thrown in main', () => {
    const thrown = new Set<string>();
    for (const file of sources(join(__dirname, '../../../src/main'))) {
      for (const match of readFileSync(file, 'utf8').matchAll(/new IpcError\(\s*'([a-z-]+)'/g))
        if (match[1]) thrown.add(match[1]);
    }
    expect(thrown.size).toBeGreaterThan(5);
    for (const code of [
      ...HOST_ERROR_CODES,
      ...DAEMON_ERROR_CODES,
      ...NATIVE_ADDON_ERROR_CODES,
      ...thrown,
    ])
      expect(hasKnownCode(code), `no reason for "${code}"`).toBe(true);
  });

  it('are localised; unknown codes get the generic reason, never the raw text', () => {
    const english = createTranslator('en');
    const czech = createTranslator('cs');
    const failure = new HostError('permission-denied', 'EACCES: permission denied, open /x');
    expect(errorInfo(failure)).toEqual({
      code: 'permission-denied',
      message: 'EACCES: permission denied, open /x',
    });
    expect(english.t(errorMessageKey(errorInfo(failure).code))).toBe('permission denied');
    expect(czech.t(errorMessageKey(errorInfo(failure).code))).toBe('přístup odepřen');
    const errno = Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    expect(czech.t(errorMessageKey(errorInfo(errno).code))).toBe('disk je plný');
    // A file the user may not write (HostError from saving) vs a read-only volume (errno).
    expect(english.t(errorMessageKey('read-only'))).toBe('it is read-only');
    expect(czech.t(errorMessageKey('EROFS'))).toBe('disk je jen pro čtení');
    const odd = new TypeError('Cannot read properties of undefined');
    expect(english.t(errorMessageKey(errorInfo(odd).code))).toBe('something went wrong');
    expect(czech.t(errorMessageKey(errorInfo('weird').code))).toBe('něco se pokazilo');
  });

  it('an unusable native addon says what to do: rebuild in a checkout, reinstall the app', () => {
    const english = createTranslator('en');
    const czech = createTranslator('cs');
    expect(english.t(errorMessageKey('native-addon-outdated'))).toContain('“npm run build”');
    expect(czech.t(errorMessageKey('native-addon-outdated'))).toContain('„npm run build“');
    expect(english.t(errorMessageKey('native-addon-damaged'))).toContain('reinstall vTerminal');
    expect(czech.t(errorMessageKey('native-addon-damaged'))).toContain(
      'nainstalujte vTerminal znovu',
    );
  });

  it('Czech says "nezapsané" for uncommitted git changes', () => {
    expect(cs.explorer.git.dirty).toBe('Nezapsané změny v gitu');
  });
});
