/** scripts/signing/identity.mjs: finding the release certificate and the requirement it gives. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  APP_ID,
  CERT_SHA1,
  designatedRequirement,
  identitiesNamed,
  parseSearchList,
  signingKeychain,
} from '../../../scripts/signing/identity.mjs';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('release signing identity', () => {
  it('pins the app id and the certificate, anchored at its root', () => {
    expect(APP_ID).toBe('dev.vterminal.app');
    expect(CERT_SHA1).toMatch(/^[0-9A-F]{40}$/);
    expect(designatedRequirement()).toBe(
      `identifier "dev.vterminal.app" and certificate root = H"${CERT_SHA1.toLowerCase()}"`,
    );
  });

  it('reads identities from `security find-identity`, untrusted ones included', () => {
    const hash = 'C2320C9998CE13591D4930AC6AF348099B77FC70';
    const other = 'F978657F8C91C0918102F9F2AE99D7354CBC293F';
    const output = [
      'Policy: Code Signing',
      '  Matching identities',
      `  1) ${hash} "vTerminal" (CSSMERR_TP_NOT_TRUSTED)`,
      `  2) ${other} "vTerminal Test" (CSSMERR_TP_NOT_TRUSTED)`,
      '     2 identities found',
      '',
      '  Valid identities only',
      '     0 valid identities found',
    ].join('\n');
    expect(identitiesNamed(output)).toEqual([hash]);
    expect(identitiesNamed(output, 'vTerminal Test')).toEqual([other]);
    expect(identitiesNamed('     0 identities found')).toEqual([]);
  });

  it('parses the keychain search list', () => {
    expect(
      parseSearchList(
        '    "/Users/me/Library/Keychains/login.keychain-db"\n    "/Library/Keychains/System.keychain"\n',
      ),
    ).toEqual([
      '/Users/me/Library/Keychains/login.keychain-db',
      '/Library/Keychains/System.keychain',
    ]);
  });

  it('finds the workflow keychain, else the local one, else none (ad-hoc builds)', () => {
    const home = mkdtempSync(join(tmpdir(), 'vterm-signing-'));
    dirs.push(home);
    expect(signingKeychain({}, home)).toBeNull();
    const dir = join(home, '.vterminal-signing');
    mkdirSync(dir);
    writeFileSync(join(dir, 'vterminal-signing.keychain-db'), '');
    expect(signingKeychain({}, home)).toBeNull();
    writeFileSync(join(dir, 'keychain-password'), 'secret\n');
    expect(signingKeychain({}, home)).toEqual({
      path: join(dir, 'vterminal-signing.keychain-db'),
      password: 'secret',
    });
    expect(
      signingKeychain(
        { VTERM_SIGNING_KEYCHAIN: '/tmp/ci.keychain-db', VTERM_SIGNING_KEYCHAIN_PASSWORD: 'pw' },
        home,
      ),
    ).toEqual({ path: '/tmp/ci.keychain-db', password: 'pw' });
    expect(() => signingKeychain({ VTERM_SIGNING_KEYCHAIN: '/tmp/ci.keychain-db' }, home)).toThrow(
      /VTERM_SIGNING_KEYCHAIN_PASSWORD/,
    );
  });
});
